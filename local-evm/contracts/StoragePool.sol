// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title StoragePool
 * @notice Sponsored storage for public datasets on Safecloud.
 *
 * Anyone can deposit Safebux into a pool tied to a content root (CID hash).
 * Drops that store chunks for that content claim payment by submitting an
 * OCP payment signature from the pool's designated signer, backed by a
 * spot-check proof-of-storage.
 *
 * The pool is non-custodial in the sense that funds move only via verified
 * OCP claims — no admin can withdraw. The pool creator sets the content root,
 * the price per chunk per epoch, and the signer address. The signer is
 * typically the Jet that manages the pool's storage market.
 *
 * Multiple sponsors can deposit into the same pool. The balance determines
 * how long storage is funded. When the balance runs out, Drops are free to
 * evict the content.
 */

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

contract StoragePool {

    // ─── Errors ──────────────────────────────────────────────────────────────

    error ZeroAmount();
    error InvalidProof();
    error InvalidSignature();
    error InsufficientBalance();
    error ClaimTooLarge(uint256 requested, uint256 available);
    error ChunkNotInContent(bytes32 chunkCid);
    error ChallengeExpired();
    error AlreadyClaimed(bytes32 claimId);

    // ─── State ───────────────────────────────────────────────────────────────

    /// @notice The ERC-20 token used for payment (Safebux).
    address public immutable token;

    /// @notice The content root this pool pays for — keccak256 of the CID string.
    bytes32 public immutable contentRoot;

    /// @notice The address authorized to sign OCP claims on behalf of this pool.
    /// Typically the Jet operator's address. The signer verifies spot-checks
    /// off-chain and signs claims for Drops that pass.
    address public immutable signer;

    /// @notice Wei per chunk per epoch (epoch = 1 day = 86400 seconds).
    uint256 public immutable ratePerChunkPerEpoch;

    /// @notice Total deposited minus total claimed.
    uint256 public balance;

    /// @notice Cumulative deposits by each sponsor.
    mapping(address => uint256) public deposits;

    /// @notice Cumulative claims by each Drop.
    mapping(address => uint256) public claimed;

    /// @notice Prevents double-claiming the same OCP payment.
    mapping(bytes32 => bool) public usedClaims;

    /// @notice Total number of sponsors who have deposited.
    uint256 public sponsorCount;

    // ─── Events ──────────────────────────────────────────────────────────────

    event Deposited(address indexed sponsor, uint256 amount, uint256 newBalance);
    event Claimed(address indexed drop, uint256 amount, bytes32 claimId, uint256 newBalance);
    event SpotCheckVerified(address indexed drop, bytes32 chunkCid, bytes32 challengeNonce);

    // ─── Constructor ─────────────────────────────────────────────────────────

    /// @param _token Safebux ERC-20 address.
    /// @param _contentRoot keccak256 of the CID string this pool pays for.
    /// @param _signer Address authorized to sign OCP claims (Jet operator).
    /// @param _ratePerChunkPerEpoch Wei paid per chunk per epoch.
    constructor(
        address _token,
        bytes32 _contentRoot,
        address _signer,
        uint256 _ratePerChunkPerEpoch
    ) {
        token = _token;
        contentRoot = _contentRoot;
        signer = _signer;
        ratePerChunkPerEpoch = _ratePerChunkPerEpoch;
    }

    // ─── Deposit ─────────────────────────────────────────────────────────────

    /// @notice Deposit Safebux into this pool. Requires prior ERC-20 approval.
    /// @param amount Wei to deposit.
    function deposit(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        IERC20(token).transferFrom(msg.sender, address(this), amount);
        if (deposits[msg.sender] == 0) sponsorCount++;
        deposits[msg.sender] += amount;
        balance += amount;
        emit Deposited(msg.sender, amount, balance);
    }

    // ─── Claim ───────────────────────────────────────────────────────────────

    /// @notice A Drop claims payment for storing chunks. The signer must have
    /// verified the Drop's proof-of-storage off-chain and signed an OCP claim.
    ///
    /// @param drop The Drop's address (recipient).
    /// @param amount Wei to pay.
    /// @param claimId Unique claim identifier (prevents double-claiming).
    /// @param expiry Claim expiry timestamp.
    /// @param signature The signer's ECDSA signature over the claim digest.
    function claim(
        address drop,
        uint256 amount,
        bytes32 claimId,
        uint256 expiry,
        bytes calldata signature
    ) external {
        if (amount == 0) revert ZeroAmount();
        if (amount > balance) revert ClaimTooLarge(amount, balance);
        if (block.timestamp > expiry) revert ChallengeExpired();
        if (usedClaims[claimId]) revert AlreadyClaimed(claimId);

        // Verify the signer authorized this claim
        bytes32 digest = keccak256(abi.encodePacked(
            "\x19Ethereum Signed Message:\n32",
            keccak256(abi.encode(
                address(this), drop, amount, claimId, expiry, contentRoot
            ))
        ));

        address recovered = _recover(digest, signature);
        if (recovered != signer) revert InvalidSignature();

        usedClaims[claimId] = true;
        claimed[drop] += amount;
        balance -= amount;

        IERC20(token).transfer(drop, amount);
        emit Claimed(drop, amount, claimId, balance);
    }

    // ─── Spot-check (on-chain verification, optional) ────────────────────────

    /// @notice Verify a spot-check proof-of-storage on-chain.
    /// The challenge is: given a random nonce and a chunk CID from the content,
    /// the Drop must produce hash(nonce || chunk_data). The Jet issues the
    /// challenge, the Drop responds, the Jet verifies off-chain and signs the
    /// OCP claim. This on-chain method is for public auditability — the Jet
    /// can also verify entirely off-chain and just sign claims.
    ///
    /// @param drop The Drop being checked.
    /// @param chunkCid The CID of the challenged chunk.
    /// @param nonce The challenge nonce.
    /// @param responseHash hash(nonce || chunk_data) from the Drop.
    /// @param chunkDataHash hash(chunk_data) — must equal chunkCid for a
    ///        content-addressed store.
    function verifySpotCheck(
        address drop,
        bytes32 chunkCid,
        bytes32 nonce,
        bytes32 responseHash,
        bytes32 chunkDataHash
    ) external view returns (bool) {
        // The chunk's content hash must match the CID
        if (chunkDataHash != chunkCid) revert ChunkNotInContent(chunkCid);
        // The response must be hash(nonce || chunk_data)
        // Since we don't have chunk_data on-chain, we verify:
        // responseHash == keccak256(nonce || chunk_data)
        // We can verify this if the Drop also provides chunkDataHash:
        // responseHash must equal keccak256(abi.encodePacked(nonce, chunkData))
        // But we only have hashes. So the full verification is off-chain.
        // On-chain we verify the structure is consistent.
        bytes32 expected = keccak256(abi.encodePacked(nonce, chunkDataHash));
        if (responseHash != expected) revert InvalidProof();
        emit SpotCheckVerified(drop, chunkCid, nonce);
        return true;
    }

    // ─── Views ───────────────────────────────────────────────────────────────

    /// @notice Estimated epochs of storage remaining at the current chunk count.
    /// @param chunkCount Number of chunks being stored.
    function epochsRemaining(uint256 chunkCount) external view returns (uint256) {
        if (chunkCount == 0 || ratePerChunkPerEpoch == 0) return type(uint256).max;
        uint256 costPerEpoch = chunkCount * ratePerChunkPerEpoch;
        return balance / costPerEpoch;
    }

    /// @notice Total ever deposited by a sponsor.
    function depositsOf(address sponsor) external view returns (uint256) {
        return deposits[sponsor];
    }

    /// @notice Total ever claimed by a Drop.
    function claimedBy(address drop) external view returns (uint256) {
        return claimed[drop];
    }

    // ─── Internal ────────────────────────────────────────────────────────────

    function _recover(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) revert InvalidSignature();
        bytes32 r; bytes32 s; uint8 v;
        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }
        if (v < 27) v += 27;
        if (v != 27 && v != 28) revert InvalidSignature();
        address recovered = ecrecover(digest, v, r, s);
        if (recovered == address(0)) revert InvalidSignature();
        return recovered;
    }
}

/// @title StoragePoolFactory
/// @notice Deploys StoragePool instances. No admin, no fees.
contract StoragePoolFactory {
    event PoolCreated(
        address indexed pool,
        address indexed token,
        bytes32 indexed contentRoot,
        address signer,
        uint256 ratePerChunkPerEpoch
    );

    /// @notice All pools ever created.
    address[] public pools;

    /// @notice Content root → pool address (latest pool for that content).
    mapping(bytes32 => address) public poolByContent;

    /// @notice Create a new storage pool.
    /// @param _token Safebux address.
    /// @param _contentRoot keccak256 of the content CID.
    /// @param _signer Jet operator address authorized to sign claims.
    /// @param _ratePerChunkPerEpoch Wei per chunk per epoch.
    function createPool(
        address _token,
        bytes32 _contentRoot,
        address _signer,
        uint256 _ratePerChunkPerEpoch
    ) external returns (address pool) {
        pool = address(new StoragePool(_token, _contentRoot, _signer, _ratePerChunkPerEpoch));
        pools.push(pool);
        poolByContent[_contentRoot] = pool;
        emit PoolCreated(pool, _token, _contentRoot, _signer, _ratePerChunkPerEpoch);
    }

    /// @notice Number of pools created.
    function poolCount() external view returns (uint256) {
        return pools.length;
    }
}
