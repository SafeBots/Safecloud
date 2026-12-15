'use strict';
const {shell,icon,script}=require('../JetViews');

// The same static markup for every visitor. Account data arrives only after
// the browser has signed in with an explicitly enrolled passkey on this site.
module.exports=function accountView(){
    const js=['ocp','identity-protocol','identity-client','account-access'].map(n=>script('js/'+n)).join('');
    return shell('App account',`
<div class="account">
  <div class="account-head">
    <div class="kicker">${icon('key',17)} App account</div>
    <h1>Access across domains</h1>
    <p>Use a separate passkey for each approved address of this Jet. Link a second one while you can still open the first.</p>
    <div class="account-site">${icon('lock',16)} <span id="address"></span></div>
  </div>
  <noscript><p class="warning">Enable JavaScript to use a passkey.</p></noscript>
  <p class="account-status" role="status" tabindex="-1" id="account-status"></p>
  <div class="account-grid" id="signed-out">
    <section class="panel">
      <h2>Sign in to your app</h2>
      <p>Use the account and stream your Jet operator approved.</p>
      <form id="login" autocomplete="off">
        <label for="account-id">Account ID</label>
        <input id="account-id" type="text" maxlength="128" spellcheck="false" autocapitalize="none" placeholder="ada" required>
        <label for="account-stream">Stream name</label>
        <input id="account-stream" type="text" maxlength="256" autocapitalize="none" spellcheck="false" placeholder="work/main" required>
        <label for="public-file">Public passkey record</label>
        <input id="public-file" type="file" accept=".json,application/json">
        <p class="note" id="current-record">Choose the JSON record created on this address. It contains only public information.</p>
        <label class="account-check"><input type="checkbox" id="remember"> Remember the account and public record on this device</label>
        <div class="actions"><button type="submit" id="enter">${icon('key',18)} Sign in with passkey</button>
        <button type="button" class="quiet" id="forget" hidden>Forget record</button></div>
      </form>
    </section>
    <section class="panel" id="registration">
      <h2>New to this address?</h2>
      <ol class="account-help">
        <li>Ask the operator for an account ID and stream name. Enter both in the sign-in form.</li>
        <li>Use a passkey with PRF support. Save the public record for this address.</li>
        <li>Have your operator verify and approve the record for the same account. Then sign in here.</li>
      </ol>
      <button type="button" class="quiet" id="new-key">${icon('key',18)} Create a passkey</button>
      <div id="enrolled" hidden>
        <p><strong>Save this record before leaving.</strong> Give a copy to the operator. Confirm this public key fingerprint independently.</p>
        <code id="fingerprint"></code>
        <button type="button" class="quiet" id="save-public">Save public record</button>
      </div>
      <p class="note">Creating a passkey alone gives no access. Jet administrator and Drop passkeys are separate.</p>
    </section>
  </div>
  <div id="signed-in" hidden>
    <div class="row account-person"><div><strong id="account-name"></strong><span id="grant"></span></div>
      <button id="exit" type="button" class="quiet">${icon('out',17)} Sign out</button>
    </div>
    <section class="panel first-vault" id="first" hidden>
      <h2>Start your account vault</h2>
      <p>This stream has no vault yet. Create its encryption key once, on an address you trust. Your browser protects the key with this passkey and sends an encrypted copy to the Jet.</p>
      <p>Before relying on this vault, link another approved address and verify it. Losing every linked passkey or the Jet’s stored records can prevent recovery.</p>
      <div class="actions"><button id="create-vault" type="button">${icon('lock',17)} Create vault</button></div>
    </section>
    <div class="account-grid" id="linked" hidden>
      <section class="panel">
        <div class="access-ok">${icon('check',19)} Key verified</div>
        <h2>Vault access confirmed</h2>
        <p>Your passkey opened this stream’s key on this address. Check it again from the second address before retiring the first.</p>
        <div class="actions"><button id="verify-key" type="button" class="quiet">${icon('refresh',16)} Test access</button></div>
        <hr>
        <h3>Try an encrypted note</h3>
        <p>Save a small test note to a file. Transfer it to your other device to check that both addresses can open it.</p>
        <form id="note-form" autocomplete="off">
          <label for="vault-note">Test note · up to 32 KiB</label>
          <textarea id="vault-note" rows="3" maxlength="32768" placeholder="A message for my second device" spellcheck="false"></textarea>
          <button type="submit" class="quiet" id="save-note">Save encrypted note</button>
          <label for="sealed-note">Open a saved note</label>
          <input id="sealed-note" type="file" accept=".json,application/json">
          <p class="note">Only the downloaded file holds this note. Keep independent backups and use test data in this beta.</p>
        </form>
      </section>
      <section class="panel">
        <h2>Link a second address</h2>
        <ol class="account-help">
          <li>On the other site, sign in to this account and stream. Choose <strong>Get linking code</strong>.</li>
          <li>Verify the other browser’s address and copy its code here.</li>
          <li>Approve here, then choose <strong>Finish linking</strong> in that browser.</li>
        </ol>
        <form autocomplete="off" id="approve">
          <label for="destination">Other site’s HTTPS address</label>
          <input type="url" id="destination" spellcheck="false" autocapitalize="none" placeholder="https://jet.example.org" maxlength="288" required>
          <label for="pair-code">Code from your other browser</label>
          <input type="text" id="pair-code" spellcheck="false" autocapitalize="none" maxlength="32" required>
          <label class="account-check"><input type="checkbox" id="owner-confirm" required> I checked both addresses. I created this code myself.</label>
          <div class="actions"><button type="submit">${icon('shield',18)} Approve link</button></div>
        </form>
        <p class="note">Keep both tabs open until linking finishes. Never approve a code sent by someone else.</p>
      </section>
    </div>
    <div id="pending" class="account-grid" hidden>
      <section class="panel">
        <h2>Get a linking code</h2>
        <p>This passkey is approved for your account. Another linked passkey must confirm access to its encrypted vault.</p>
        <div class="actions"><button id="request-link" type="button">${icon('key',18)} Get linking code</button></div>
        <div id="challenge" hidden>
          <p class="note">Enter this code only on your other trusted address. Keep this tab open.</p>
          <code id="linking-code"></code>
          <p class="note" id="link-end"></p>
        </div>
      </section>
      <section class="panel">
        <h2>Confirm on both sites</h2>
        <p>In the other browser, sign in with a linked passkey. Approve the exact address above and the code shown here. Then return here.</p>
        <form id="finish" autocomplete="off">
          <label for="source">Address that approved this link</label>
          <input type="url" id="source" spellcheck="false" autocapitalize="none" placeholder="https://first.example.org" maxlength="288" required>
          <div class="actions"><button type="submit" id="complete" disabled>Finish linking ${icon('arrow',16)}</button></div>
        </form>
      </section>
    </div>
  </div>
  <p class="account-foot">Only link addresses you trust to serve the app. <a href="/developers/domains.html#vault">How account access works ${icon('arrow',15)}</a></p>
</div>`,js,'Account');
};
