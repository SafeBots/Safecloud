'use strict';
(() => {
    const el = (id) => document.getElementById(id),
        start = el('launch'),
        quota = el('quota'),
        msg = el('message');
    let running = false,
        registered = false,
        selected = 5,
        timer,
        releaseLock,
        paymentReady = false,
        volunteer = false;
    const { bytes, count, duration, graph, time } = window.JetChart,
        chart = graph();
    const points = [];
    let refreshing = false,
        readyToLaunch = false,
        enoughRoom = true;
    const GiB = 1073741824;
    document.querySelectorAll('[data-host]').forEach((e) => (e.textContent = location.host));
    const state = (s, offline = false) => {
        el('connection').textContent = s;
        el('connection').classList.toggle('offline', offline);
    };
    const units=el('storageUnit');
    let availableBytes=25*GiB;
    function limits() {
        const small=units.value==='MiB';
        quota.min='1';
        quota.max=String(Math.max(1,Math.min(small?1024:25,Math.floor(availableBytes/(small?1048576:GiB)))));
        if(+quota.value>+quota.max)quota.value=quota.max;
        updateQuota();
    }
    units.onchange=()=>{
        const next=units.value==='MiB'?64:5;
        limits();
        quota.value=String(Math.min(next,+quota.max));
        updateQuota();
    };
    function updateQuota() {
        selected = Number(quota.value)/(units.value==='MiB'?1024:1);
        el('quotaValue').textContent = quota.value + ' '+units.value;
        quota.setAttribute('aria-valuetext',el('quotaValue').textContent);
        el('minLimit').textContent = quota.min + ' '+units.value;
        el('maxLimit').textContent = quota.max + ' '+units.value;
    }
    quota.addEventListener('input', updateQuota);
    updateQuota();
    async function estimate() {
        if (!navigator.storage?.estimate) return;
        try {
            const s = await navigator.storage.estimate();
            if (!Number.isFinite(s.quota) || !Number.isFinite(s.usage)) return;
            const free = Math.max(0, s.quota - s.usage);
            availableBytes=free+(recovery?.summary.bytes||0);
            if(availableBytes<GiB) {
                units.value='MiB';
                units.options[0].disabled=true;
                limits();
                quota.value=String(Math.min(64,+quota.max));
            }
            limits();
            enoughRoom = availableBytes >= 1048576;
            el('available').textContent = enoughRoom
                ? 'About ' + bytes(free) + ' available in this browser. Browser limits can change.'
                : 'Less than 1 MiB available. Free some browser storage and reload to start a new Drop.';
            quota.disabled = !enoughRoom;
        } catch (_) {
            /* The limit remains a ceiling even if estimation is unavailable. */
        }
    }
    async function ready() {
        if (!window.Q || !Q.Safecloud || !Q.Safecloud.Drops || !Q.Safecloud.Jets || !window.io) {
            msg.textContent =
                'Drop software did not load. Ask the Jet operator to install the browser runtime.';
            return;
        }
        if (location.hostname === '127.0.0.1' && location.protocol === 'http:') {
            const alias = new URL('/Drop', location.origin);
            alias.hostname = 'localhost';
            el('localLaunch').href = alias.href;
            el('localLaunch').hidden = false;
            msg.textContent = 'Use the localhost address for a passkey on this computer.';
            start.hidden = true;
            return;
        }
        if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) {
            msg.textContent = 'HTTPS and a passkey-capable browser are required.';
            return;
        }
        if (el('resume')) {
            try {
                if (!window.DropRecovery) throw Error('The recovery page is incomplete.');
                recovery = await window.DropRecovery.route();
                activeJet = recovery.target;
            } catch (e) {
                el('verifyJet').disabled=true;
                el('rejoinResult').setAttribute('data-error','');
                el('rejoinResult').textContent=e.message;
                return;
            }
        }
        await estimate();
        try {
            nextStatus = async () => {
                const response = await fetch(activeJet+'/Safecloud/api/status', {credentials:'omit', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(8000)});
                if (!response.ok) throw Error('Jet unavailable');
                return response.json();
            };
            const network = await nextStatus();
            if (network.requiresPayment && !(network.paymentsConfigured && network.signing)) {
                msg.textContent = 'The Jet payment configuration is unavailable.';
                return;
            }
            volunteer = !network.requiresPayment;
        } catch (_) {
            msg.textContent = 'Could not contact this Jet. Reload to try again.';
            return;
        }
        const original = Q.Config.get.bind(Q.Config);
        Q.Config.get = (p, d) => {
            const k = Array.isArray(p) ? p.join('.') : p;
            if (k === 'Safecloud.drop.storageGB') return selected;
            if (volunteer && k === 'Safecloud.drop.minPerChunkWei') return '0';
            return original(p, d);
        };
        Q.Safecloud.Jets.onDisconnect.add(() => {
            registered = false;
            window.dispatchEvent(new Event('safecloud-pilot-ineligible'));
            state('Disconnected · reconnecting', true);
            el('claim').disabled = true;
        });
        Q.Safecloud.Jets.onConnect.add(() => {
            if (running) {
                registered = false;
                state('Reconnecting Drop…', true);
            }
        });
        window.addEventListener('safecloud-drop-registered', () => {
            if (running) {
                registered = true;
                state('Connected — ready to serve');
                window.dispatchEvent(new Event('safecloud-pilot-eligible'));
            }
        });
        if (recovery) {
            const unitBytes=units.value==='MiB'?1048576:GiB;
            quota.value=String(Math.min(+quota.max,Math.max(+quota.value,Math.ceil(recovery.summary.bytes/unitBytes))));
            updateQuota();
            el('launchText').textContent='Reconnect with original passkey';
        }
        if (!enoughRoom) {
            msg.textContent = 'Setup paused until browser storage is available.';
            return;
        }
        readyToLaunch = true;
        start.disabled = false;
        msg.textContent = volunteer
            ? 'Volunteer pilot — no paid rewards are currently enabled. Nothing is shared until you confirm setup.'
            : 'Nothing is shared until you confirm setup. Rewards depend on funded requests.';
    }

    // Plot local events on a steady clock. Network and wallet latency never
    // delay a sample. Leave gaps across long background suspensions.
    let metric = 'rate', range = '1m', previous = null, lastLog, checking = false, claiming = false;
    let activeJet = location.origin, nextStatus, refreshTerms, recovery, renew, expires;
    function disconnectRecovered() {
        if (!running || !recovery) return;
        running=false;
        registered=false;
        clearInterval(renew);
        clearInterval(timer);
        clearInterval(refreshTerms);
        clearTimeout(expires);
        try { Q.Socket.disconnectAll('/Safecloud/cloud'); } catch (_) {}
        if (releaseLock) releaseLock();
        location.replace('/Drop/recover');
    }
    async function authorize() {
        const approval=await recovery.verify();
        clearTimeout(expires);
        expires=setTimeout(disconnectRecovered,Math.max(0,approval.expiresAt-Date.now()));
        recovery.expiresAt=approval.expiresAt;
    }
    const refreshGraph = () => {
        if (!points.length) return;
        const at = points.at(-1).at;
        const empty = metric === 'earnings' && volunteer ? 'Volunteer Jet · No payouts' : 'No activity in this window';
        chart.update({range, trailing:true, interval:1000, at, empty,
            points:points.filter(p => p.at >= at - (range === '1m' ? 60000 : 300000))}, metric);
        el('metricHelp').textContent = metric === 'earnings'
            ? (volunteer ? 'This Jet is unpaid. Serving data does not earn Safebux.'
                : 'Estimated rate for reads with payment tokens. Check your wallet for confirmed payments.')
            : metric === 'rate'
              ? 'New encrypted writes and data served per second.'
              : 'Current storage and total data served since launch.';
    };
    for (const key of ['metric','window']) {
        const buttons = document.querySelectorAll('#live [data-'+key+']');
        for (const button of buttons) {
            button.addEventListener('click', () => {
                for (const b of buttons) b.setAttribute('aria-pressed', String(button === b));
                if (key === 'metric') metric = button.dataset.metric;
                else range = button.dataset.window;
                refreshGraph();
            });
        }
    }
    function transfers(events) {
        const list = events.filter(e => e.kind==='put'||e.kind==='get').slice(-6).reverse();
        const stamp = JSON.stringify(list);
        if (stamp === lastLog) return;
        lastLog = stamp;
        el('emptyLog').hidden = list.length > 0;
        el('transfers').replaceChildren(...list.map(e => {
            const row = document.createElement('li');
            row.className = e.kind;
            for (const text of [time(e.t), e.kind==='put'?'Stored a chunk':'Served a chunk', bytes(e.bytes)]) {
                const cell = document.createElement('span');
                cell.textContent = text;
                row.append(cell);
            }
            return row;
        }));
    }
    async function refresh() {
        if (!running || refreshing) return;
        refreshing = true;
        try {
            const s = await Q.Safecloud.Drops.getStats();
            if (!running) return;
            const at = Date.now();
            el('stored').textContent = bytes(s.storedBytes);
            el('served').textContent = bytes(s.servedBytes);
            el('chunks').textContent = count(s.servedChunks);
            el('chunkLabel').textContent = s.servedChunks===1 ? 'chunk served' : 'chunks served';
            el('uptime').textContent = duration((s.uptime || 0) / 1000);
            el('usage').max = selected * GiB;
            el('usage').value = Math.min(selected * GiB, s.storedBytes);
            el('usageText').textContent = bytes(s.storedBytes) + ' of ' + el('quotaValue').textContent;
            el('protected').textContent = bytes(s.protectedBytes||0)+' protected at last inventory · '+
                count(s.evictedChunks||0)+(s.evictedChunks===1?' chunk evicted':' chunks evicted')+' this session';
            el('identity').textContent = s.evmAddress ? 'Drop address · ' + s.evmAddress : '';
            el('storedCount').textContent = count(s.storedChunks)+(s.storedChunks===1?' chunk stored':' chunks stored');
            el('proofs').textContent = count(s.challenges) + ' storage challenges this session';
            el('dropUpdate').textContent = 'Updated ' + time(at);
            el('storageNotice').hidden = s.storedBytes <= selected * GiB;
            el('storageNotice').textContent = 'Existing data exceeds this limit. New chunks need space.';
            const estimated = volunteer ? 0 : s.estimatedSafebux;
            const rate = Number(Q.Safecloud.Jets.info?.drop?.sbuxPerMB);
            el('earnedLabel').textContent = volunteer ? 'Safebux earned' : 'Safebux estimate';
            el('earned').textContent = Number.isFinite(estimated) ? estimated.toFixed(6) : '—';
            el('rewardRate').textContent = volunteer ? 'Volunteer Jet · No payout' :
                Number.isFinite(rate) && rate>=0 ? rate+' SBUX per MiB · Estimate' : 'Rate unavailable';
            const elapsed = previous && (at-previous.at)/1000;
            const delta = (value, before) => elapsed > 0 && elapsed < 2.1 && Number.isFinite(value) &&
                Number.isFinite(before) ? Math.max(0, value-before)/elapsed : null;
            if (elapsed<0) points.length = 0;
            const earning = delta(estimated,previous?.estimated);
            points.push({at, storedBytes:s.storedBytes, servedBytes:s.servedBytes,
                writeRate:delta(s.writtenBytes,previous?.writtenBytes),
                serveRate:delta(s.servedBytes,previous?.servedBytes),
                earningRate:earning===null ? null : 60*earning});
            previous = {at, writtenBytes:s.writtenBytes, servedBytes:s.servedBytes, estimated};
            while (points.length>310 || points[0]?.at<at-300000) points.shift();
            refreshGraph();
            transfers(s.activity || []);
        } catch (_) {
            el('dropUpdate').textContent = 'Statistics unavailable';
        } finally {
            refreshing = false;
        }
    }
    // Authorizations are cumulative ceilings, not receipts. Keep all six
    // decimal places, including for amounts outside the safe Number range.
    function amount(units) {
        const n = BigInt(units);
        if (n<0n) throw Error('Invalid Safebux amount');
        return (n/1000000n).toString()+'.'+(n%1000000n).toString().padStart(6,'0')+' SBUX';
    }
    async function payments() {
        if (!running || checking) return;
        checking = true;
        try {
            const d = await nextStatus();
            const i = Q.Safecloud.Jets.info;
            paymentReady = !!(!volunteer && d.requiresPayment && d.paymentsConfigured && d.signing &&
                i?.requirePayment && i.safebux?.address && i.openclaiming?.address);
            el('claim').hidden = el('pending').hidden = !paymentReady;
            if (paymentReady) {
                const p = await Q.Safecloud.Drops.getPaymentStats();
                const cap = BigInt(p.totalWei), limit = BigInt(p.thresholdWei);
                el('reward').textContent = count(p.tokens)+(p.tokens===1?' pending authorization.':' pending authorizations.')+
                    ' Your wallet shows actual payments.';
                el('ceiling').textContent = 'Up to '+amount(cap);
                el('claimThreshold').textContent = 'Claim threshold · '+amount(limit);
                el('claimProgress').value = limit>0n ? Number(cap<limit?cap*100n/limit:100n) : p.tokens ? 100 : 0;
                el('claim').disabled = !registered || !p.claimable || claiming;
            } else {
                el('reward').textContent = d.requiresPayment || !volunteer
                    ? 'Payment terms changed or are unavailable. Reopen the Drop to review them.'
                    : 'Volunteer pilot. This Jet does not pay for storage or traffic.';
                el('claim').disabled = true;
            }
        } catch (_) {
            paymentReady = false;
            el('pending').hidden = true;
            el('claim').hidden = el('claim').disabled = true;
            el('reward').textContent = 'Payment information unavailable.';
        } finally {
            checking = false;
        }
    }
    async function storage(request) {
        const button = el('persist');
        const info = el('persistence');
        button.disabled = true;
        try {
            if (!navigator.storage?.persisted) {
                info.textContent = 'The browser manages storage on this site.';
                return;
            }
            const kept = request ? await navigator.storage.persist() : await navigator.storage.persisted();
            info.textContent = kept ? 'Persistent storage enabled for this site.'
                : request ? 'The browser did not grant persistent storage. You can still serve.'
                : 'The browser may evict this site’s data when space runs low.';
            button.hidden = kept || typeof navigator.storage.persist!=='function';
        } catch (_) {
            info.textContent = 'This browser could not confirm persistence. Data may be evicted.';
        } finally {
            button.disabled = false;
        }
    }
    el('persist').addEventListener('click',()=>storage(true));
    el('returnLink').textContent = location.origin+'/Drop';
    start.addEventListener('click', async () => {
        if (running || !readyToLaunch) return;
        readyToLaunch = false;
        start.disabled = true;
        quota.disabled = true;
        units.disabled=true;
        updateQuota();
        msg.textContent = 'Waiting for your passkey and Jet registration…';
        try {
            if (recovery) {
                if (recovery.summary.bytes>selected*GiB) throw Error('Choose a limit large enough for the saved inventory.');
                await authorize();
            }
            if (navigator.locks) {
                const ok = await new Promise((resolve, reject) =>
                    navigator.locks
                        .request('safecloud-drop-active', { ifAvailable: true }, async (lock) => {
                            resolve(!!lock);
                            if (lock) await new Promise((r) => (releaseLock = r));
                        })
                        .catch(reject),
                );
                if (!ok) throw Error('A Drop is already active in another tab.');
            }
            let deadline, accepting=true;
            try {
                await Promise.race([
                    Q.Safecloud.Drops.init({
                        jetUrl: activeJet,
                        resumeOnly: !!recovery,
                        authorizeRegistration: async used=>{
                            if (recovery) {
                                if (used>selected*GiB) throw Error('The saved inventory grew. Choose a larger limit.');
                                await authorize();
                            }
                            if (!accepting) throw Error('Registration timed out');
                        },
                        requirePasskey: true,
                        servingPolicy: { serveWhen: 'always' },
                    }),
                    new Promise(
                        (_, reject) =>
                            (deadline = setTimeout(() => reject(Error('Registration timed out')), 90000)),
                    ),
                ]);
            } finally {
                accepting=false;
                clearTimeout(deadline);
            }
            const s = await Q.Safecloud.Drops.getStats();
            if (!s.dropId || !s.evmAddress) throw Error('The Jet did not confirm a passkey Drop.');
            running = true;
            registered = true;
            el('setup').hidden = true;
            el('live').hidden = false;
            el('live').querySelector('h1').focus();
            if (recovery) {
                if (Date.now()>=recovery.expiresAt) return disconnectRecovered();
                state('Connected via '+activeJet);
                renew=setInterval(()=>authorize().catch(disconnectRecovered),20000);
            } else {
                state('Connected — ready to serve');
                window.DropRecovery?.attach();
            }
            window.dispatchEvent(new Event('safecloud-pilot-eligible'));
            void storage(false);
            void refresh();
            void payments();
            timer = setInterval(refresh, 1000);
            refreshTerms = setInterval(payments, 5000);
        } catch (e) {
            clearTimeout(expires);
            msg.textContent = e.message + ' Reload to try again.';
            try {
                if (Q.Socket && Q.Socket.disconnectAll) Q.Socket.disconnectAll('/Safecloud/cloud');
            } catch (_) {}
            if (releaseLock) releaseLock();
        }
    });
    el('stop').addEventListener('click', () => {
        running = false;
        registered = false;
        clearInterval(timer);
        clearInterval(refreshTerms);
        clearInterval(renew);
        clearTimeout(expires);
        window.DropRecovery?.close();
        el('stop').disabled = true;
        location.reload();
    });
    el('claim').addEventListener('click', async () => {
        if (!registered || !paymentReady || claiming) return;
        claiming = true;
        el('claim').disabled = true;
        el('claimMessage').textContent = 'Asking the Jet to submit the claim…';
        try {
            const result = await Q.Safecloud.Drops.claimPayments({ direct: false });
            const tx = result?.txHashes?.find(s=>typeof s==='string' && /^0x[a-f0-9]{64}$/i.test(s));
            el('claimMessage').textContent = tx
                ? 'The Jet reported transaction '+tx+'. Check your wallet for confirmation.'
                : 'No transaction was reported. Payment is unconfirmed.';
        } catch (e) {
            el('claimMessage').textContent = 'No payment confirmed. '+e.message;
        } finally {
            claiming = false;
            await payments();
        }
    });
    if (document.readyState === 'loading')
        document.addEventListener('DOMContentLoaded', ready, { once: true });
    else ready();
})();
