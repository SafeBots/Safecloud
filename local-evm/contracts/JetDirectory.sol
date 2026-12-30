// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity ^0.8.20;

/**
 * @title JetDirectory
 * @notice On-chain Jet directory for DDoS-resilient bootstrap.
 *
 * The registrar publishes the current Jet list on-chain so clients can
 * read it from any public RPC endpoint — no DNS, no single server to
 * DDoS. The contract stores a compact snapshot: an IPFS CID pointing
 * to the full signed directory JSON, plus a list of Jet URLs for
 * direct bootstrap.
 *
 * Only the registrar (owner) can update the directory. Anyone can read.
 *
 * Design: the directory is a simple list of (url, evmAddress, region)
 * tuples. Clients iterate the list, pick a reachable Jet, and connect.
 * The list is bounded (MAX_JETS = 256) to keep gas costs predictable.
 */
contract JetDirectory {

    struct JetEntry {
        string   url;         // e.g. "https://jet1.safecloud.network"
        address  evmAddress;  // Jet's EVM wallet address
        string   region;      // e.g. "us-east-1"
        uint64   addedAt;     // block.timestamp when added
    }

    address public owner;
    JetEntry[] public jets;
    string public snapshotCid;   // IPFS CID of the full signed directory JSON
    uint64 public lastUpdated;

    uint256 public constant MAX_JETS = 256;

    event JetAdded(string url, address evmAddress, string region);
    event JetRemoved(string url, address evmAddress);
    event SnapshotUpdated(string cid, uint64 timestamp);
    event OwnerTransferred(address oldOwner, address newOwner);

    modifier onlyOwner() {
        require(msg.sender == owner, "JetDirectory: caller is not the owner");
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    /**
     * @notice Add a Jet to the directory.
     * @param url        The Jet's HTTPS URL
     * @param evmAddress The Jet's EVM wallet address
     * @param region     AWS-style region identifier
     */
    function addJet(string calldata url, address evmAddress, string calldata region)
        external onlyOwner
    {
        require(jets.length < MAX_JETS, "JetDirectory: directory full");
        require(bytes(url).length > 0, "JetDirectory: empty URL");
        require(evmAddress != address(0), "JetDirectory: zero address");

        // Check for duplicate URL
        for (uint256 i = 0; i < jets.length; i++) {
            require(
                keccak256(bytes(jets[i].url)) != keccak256(bytes(url)),
                "JetDirectory: duplicate URL"
            );
        }

        jets.push(JetEntry({
            url:        url,
            evmAddress: evmAddress,
            region:     region,
            addedAt:    uint64(block.timestamp)
        }));
        lastUpdated = uint64(block.timestamp);
        emit JetAdded(url, evmAddress, region);
    }

    /**
     * @notice Remove a Jet by its URL.
     * @param url The Jet's HTTPS URL to remove
     */
    function removeJet(string calldata url) external onlyOwner {
        bytes32 h = keccak256(bytes(url));
        for (uint256 i = 0; i < jets.length; i++) {
            if (keccak256(bytes(jets[i].url)) == h) {
                address removed = jets[i].evmAddress;
                // Swap with last and pop
                jets[i] = jets[jets.length - 1];
                jets.pop();
                lastUpdated = uint64(block.timestamp);
                emit JetRemoved(url, removed);
                return;
            }
        }
        revert("JetDirectory: Jet not found");
    }

    /**
     * @notice Update a Jet's URL (e.g. after IP change and new DNS).
     * @param oldUrl The current URL
     * @param newUrl The new URL
     */
    function updateJetUrl(string calldata oldUrl, string calldata newUrl)
        external onlyOwner
    {
        bytes32 h = keccak256(bytes(oldUrl));
        for (uint256 i = 0; i < jets.length; i++) {
            if (keccak256(bytes(jets[i].url)) == h) {
                jets[i].url = newUrl;
                lastUpdated = uint64(block.timestamp);
                return;
            }
        }
        revert("JetDirectory: Jet not found");
    }

    /**
     * @notice Publish a new directory snapshot CID.
     * @param cid IPFS CID of the full signed directory JSON
     */
    function setSnapshot(string calldata cid) external onlyOwner {
        snapshotCid = cid;
        lastUpdated = uint64(block.timestamp);
        emit SnapshotUpdated(cid, uint64(block.timestamp));
    }

    /**
     * @notice Batch add multiple Jets in one transaction.
     * @param urls       Array of Jet URLs
     * @param addrs      Array of Jet EVM addresses
     * @param regions    Array of region identifiers
     */
    function addJetsBatch(
        string[] calldata urls,
        address[] calldata addrs,
        string[] calldata regions
    ) external onlyOwner {
        require(
            urls.length == addrs.length && addrs.length == regions.length,
            "JetDirectory: array length mismatch"
        );
        require(
            jets.length + urls.length <= MAX_JETS,
            "JetDirectory: would exceed MAX_JETS"
        );
        for (uint256 i = 0; i < urls.length; i++) {
            require(bytes(urls[i]).length > 0, "JetDirectory: empty URL");
            require(addrs[i] != address(0), "JetDirectory: zero address");
            jets.push(JetEntry({
                url:        urls[i],
                evmAddress: addrs[i],
                region:     regions[i],
                addedAt:    uint64(block.timestamp)
            }));
            emit JetAdded(urls[i], addrs[i], regions[i]);
        }
        lastUpdated = uint64(block.timestamp);
    }

    /**
     * @notice Return the number of Jets in the directory.
     */
    function jetCount() external view returns (uint256) {
        return jets.length;
    }

    /**
     * @notice Return all Jets. Clients call this from any public RPC.
     */
    function allJets() external view returns (JetEntry[] memory) {
        return jets;
    }

    /**
     * @notice Transfer ownership to a new registrar.
     * @param newOwner Address of the new owner
     */
    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "JetDirectory: zero address");
        emit OwnerTransferred(owner, newOwner);
        owner = newOwner;
    }
}
