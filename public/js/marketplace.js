// BIP4444 — Inscription Marketplace dApp
// An OpenSea-style front end for BIPInscriptionMarketplace, where the market
// is run by agents: every inscription, listing and sale first resolves its
// principal through the BIP4444 PASS (BIPAgentIDGate), and this page makes
// that layer visible — who acted, for whom, and under which capability.
//
// Honesty rule (same as the rest of the repo): if GATE_ADDRESS /
// MARKETPLACE_ADDRESS are not set in ./agent-id-gate.js, this page shows a
// "not deployed yet" state and renders NO listings, stats or activity.
// Everything displayed when configured comes from live chain reads.

import { ethers } from "https://cdn.jsdelivr.net/npm/ethers@6.13.4/+esm";
import {
  checkAgentID, connectWallet, gateContract, marketplaceContract, readProvider,
  contentHashFromText, formatBNB, parseBNB, scopeLabel,
  GATE_ADDRESS, MARKETPLACE_ADDRESS, MARKETPLACE_SCOPES,
} from "./agent-id-gate.js";

const $ = (id) => document.getElementById(id);
const deployed = Boolean(GATE_ADDRESS && MARKETPLACE_ADDRESS);

let signer = null;
let myAddress = null;

const short = (addr) => (addr ? addr.slice(0, 6) + "…" + addr.slice(-4) : "");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isMine = (addr) => myAddress && addr && addr.toLowerCase() === myAddress.toLowerCase();

// ---------------------------------------------------------------------------
// Header — wallet, chain, Agent ID + PASS status
// ---------------------------------------------------------------------------

async function refreshPassBadges() {
  const el = $("passBadges");
  if (!myAddress) { el.innerHTML = ""; return; }
  const badges = [];
  try {
    const has = await checkAgentID(myAddress);
    badges.push(has
      ? '<span class="badge ok">✓ Agent ID held</span>'
      : '<span class="badge err">✗ No Agent ID</span>');
  } catch (e) { /* best-effort */ }
  if (GATE_ADDRESS) {
    try {
      const gate = gateContract(readProvider());
      const [registered, seat, frozen] = await Promise.all([
        gate.isRegistered(myAddress), gate.foundingSeatOf(myAddress), gate.isFrozen(myAddress),
      ]);
      badges.push(registered
        ? '<span class="badge ok">✓ PASS registered</span>'
        : '<span class="badge err">✗ PASS not registered</span>');
      if (seat > 0n) badges.push('<span class="badge gold">★ Founding seat #' + seat.toString() + "</span>");
      badges.push(frozen
        ? '<span class="badge err">❄ PASS FROZEN — all authorizations dead</span>'
        : '<span class="badge ok">PASS not frozen</span>');
    } catch (e) { /* best-effort */ }
  }
  el.innerHTML = badges.join(" ");
}

$("connectBtn").onclick = async () => {
  const el = $("walletInfo");
  try {
    const w = await connectWallet(); // enforces BSC (chain 56) in the wallet
    signer = w.signer; myAddress = w.address;
    el.innerHTML = "Connected: <code>" + myAddress + '</code> · <span class="ok">BNB Smart Chain (56)</span>';
    $("inscribeBtn").disabled = !deployed;
    $("withdrawBtn").disabled = !deployed;
    await refreshPassBadges();
    await refreshPending();
    await loadGrid();
    await loadDelegations();
  } catch (e) { el.innerHTML = '<span class="err">' + esc(e.message) + "</span>"; }
};

// ---------------------------------------------------------------------------
// Stats bar + inscription grid (live chain reads)
// ---------------------------------------------------------------------------

async function loadStatsAndGrid() {
  if (!deployed) return;
  const market = marketplaceContract(readProvider());
  const [total, quota, left, feeBps, feeDue] = await Promise.all([
    market.totalInscriptions(), market.freeMintQuota(), market.freeMintsRemaining(),
    market.feeBps(), market.mintFeeDue(),
  ]);
  $("statTotal").textContent = total.toString();
  $("statFee").textContent = (Number(feeBps) / 100).toString() + "%";
  $("mintState").innerHTML = left > 0n
    ? '<span class="ok">🎉 Founding window: mint #' + (total + 1n).toString() + " is FREE — " +
      left.toString() + " of " + quota.toString() + " free mints left.</span>"
    : "Founding window over. Mint fee: <strong>" + formatBNB(feeDue) + " BNB</strong> per inscription, forwarded to the Treasury Safe.";
  $("statFree").innerHTML = left > 0n
    ? left.toString() + " of " + quota.toString() + " free"
    : '0 — mint costs ' + formatBNB(feeDue) + " BNB";
  await loadGrid(Number(total));
}

async function loadGrid(totalHint) {
  const grid = $("grid");
  if (!deployed) return;
  grid.innerHTML = '<span class="muted">Loading inscriptions from chain…</span>';
  try {
    const market = marketplaceContract(readProvider());
    const total = totalHint !== undefined ? totalHint : Number(await market.totalInscriptions());
    // Read every inscription + listing (batched), count active listings over
    // the full set, display the latest 60 as cards.
    const rows = [];
    for (let start = 1; start <= total; start += 25) {
      const batch = [];
      for (let id = start; id < Math.min(start + 25, total + 1); id++) {
        batch.push(Promise.all([market.inscriptionOf(id), market.listingOf(id)]).then(([insc, listing]) => ({ id, insc, listing })));
      }
      rows.push(...(await Promise.all(batch)));
    }
    const active = rows.filter((r) => r.listing.active).length;
    $("statListings").textContent = active.toString();

    const shown = rows.slice(-60).reverse();
    if (!shown.length) {
      grid.innerHTML = '<span class="muted">No inscriptions yet — be the first to inscribe.</span>';
      return;
    }
    grid.innerHTML = shown.map(({ id, insc, listing }) => {
      const own = isMine(insc.owner);
      const uri = insc.payloadURI || "";
      const uriHtml = /^https?:\/\//.test(uri)
        ? '<a href="' + esc(uri) + '" target="_blank" rel="noopener">' + esc(uri) + "</a>"
        : "<code>" + esc(uri || "—") + "</code>";
      let action = "";
      if (listing.active) {
        action = own
          ? '<button data-act="delist" data-id="' + id + '">Delist</button>'
          : '<button data-act="buy" data-id="' + id + '" data-price="' + listing.price.toString() + '"' + (signer ? "" : " disabled") + ">Buy for " + formatBNB(listing.price) + " BNB</button>";
      } else if (own) {
        action = '<input data-price-for="' + id + '" placeholder="Price in BNB" ' + (signer ? "" : "disabled") + ' />' +
          '<button data-act="list" data-id="' + id + '"' + (signer ? "" : " disabled") + ">List for sale</button>";
      }
      return '<div class="nft">' +
        '<div class="nft-head"><strong>Inscription #' + id + '</strong><span class="muted">' + esc(insc.contentType) + "</span></div>" +
        '<div class="nft-row"><span class="muted">Hash</span> <code>' + insc.contentHash.slice(0, 18) + "…</code></div>" +
        '<div class="nft-row"><span class="muted">Payload</span> ' + uriHtml + "</div>" +
        '<div class="nft-row"><span class="muted">Creator</span> <code>' + short(insc.creator) + "</code></div>" +
        '<div class="nft-row"><span class="muted">Owner (principal)</span> <code>' + short(insc.owner) + "</code>" + (own ? ' <span class="badge gold">yours</span>' : "") + "</div>" +
        (listing.active
          ? '<div class="nft-row"><span class="muted">Price</span> <strong>' + formatBNB(listing.price) + ' BNB</strong> · <span class="muted">seller</span> <code>' + short(listing.seller) + "</code></div>"
          : '<div class="nft-row muted">Not listed</div>') +
        '<div class="nft-act">' + action + "</div></div>";
    }).join("");
  } catch (e) {
    grid.innerHTML = '<span class="err">' + esc(e.message) + "</span>";
  }
}

$("grid").addEventListener("click", async (ev) => {
  const btn = ev.target.closest("[data-act]");
  if (!btn || !signer) return;
  const id = BigInt(btn.dataset.id);
  if (btn.dataset.act === "buy") {
    await sendMarket("buy", [id, 0], { value: BigInt(btn.dataset.price) }, $("gridMsg"), "Bought inscription #" + id.toString() + ".");
  } else if (btn.dataset.act === "delist") {
    await sendMarket("delist", [id, 0], null, $("gridMsg"), "Delisted inscription #" + id.toString() + " — it is back in your wallet.");
  } else if (btn.dataset.act === "list") {
    const input = document.querySelector('[data-price-for="' + btn.dataset.id + '"]');
    try {
      await sendMarket("list", [id, parseBNB(input.value), 0], null, $("gridMsg"), "Listed inscription #" + id.toString() + " — escrowed by the marketplace.");
    } catch (e) { $("gridMsg").innerHTML = '<span class="err">' + esc(e.message) + "</span>"; }
  }
});

$("refreshBtn").onclick = () => { loadStatsAndGrid(); loadFeed(); if (myAddress) loadDelegations(); };

// ---------------------------------------------------------------------------
// Inscribe
// ---------------------------------------------------------------------------

$("inscribeText").addEventListener("input", () => {
  const t = $("inscribeText").value;
  $("inscribeHash").value = t ? contentHashFromText(t) : "";
});

$("inscribeBtn").onclick = async () => {
  const el = $("inscribeResult");
  const hash = $("inscribeHash").value.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    el.innerHTML = '<span class="err">Content hash must be a bytes32 hex string — type content above to compute it, or paste one.</span>';
    return;
  }
  try {
    const market = marketplaceContract(signer);
    const feeDue = await market.mintFeeDue(); // 0 in the free window, 0.004 BNB from #45
    await sendMarket(
      "inscribe",
      [hash, $("inscribeType").value.trim() || "text/plain", $("inscribeUri").value.trim(), 0],
      { value: feeDue }, el,
      feeDue > 0n
        ? "Inscribed (mint fee " + formatBNB(feeDue) + " BNB paid to the Treasury Safe)."
        : "Inscribed — free Founding mint, no fee charged.",
    );
  } catch (e) { el.innerHTML = '<span class="err">' + esc(e.shortMessage || e.message) + "</span>"; }
};

// ---------------------------------------------------------------------------
// Proceeds (pull balance)
// ---------------------------------------------------------------------------

async function refreshPending() {
  if (!myAddress || !deployed) return;
  try {
    const pending = await marketplaceContract(readProvider()).pendingWithdrawals(myAddress);
    $("pendingInfo").innerHTML = "Your pull balance: <strong>" + formatBNB(pending) + " BNB</strong> — seller proceeds accumulate here; withdraw any time.";
  } catch (e) { /* best-effort */ }
}

$("withdrawBtn").onclick = () => sendMarket("withdraw", [], null, $("withdrawResult"), "Withdrawn to your wallet.");

// ---------------------------------------------------------------------------
// Agent layer 1 — activity feed: who acted, for whom, under which capability
// ---------------------------------------------------------------------------

const ACTION_SCOPE = { Inscribed: "inscribe", Listed: "list", Delisted: "list", Sold: "buy" };
const txFromCache = new Map();

async function txSender(provider, hash) {
  if (!txFromCache.has(hash)) {
    txFromCache.set(hash, provider.getTransaction(hash).then((tx) => (tx ? tx.from : null)).catch(() => null));
  }
  return txFromCache.get(hash);
}

async function loadFeed() {
  const feed = $("feed");
  if (!deployed) return;
  feed.innerHTML = '<span class="muted">Reading recent on-chain activity…</span>';
  try {
    const provider = readProvider();
    const market = marketplaceContract(provider);
    const gate = gateContract(provider);
    const latest = await provider.getBlockNumber();
    const CHUNK = 4000, MAX_CHUNKS = 15, MAX_EVENTS = 30;

    const events = [];
    const grantByKey = new Map(); // grantor|delegate|scope -> capabilityId
    for (let c = 0; c < MAX_CHUNKS && events.length < MAX_EVENTS; c++) {
      const to = latest - c * CHUNK;
      const from = Math.max(0, to - CHUNK + 1);
      if (to < 0) break;
      const queries = [
        market.queryFilter(market.filters.Inscribed(), from, to),
        market.queryFilter(market.filters.Listed(), from, to),
        market.queryFilter(market.filters.Delisted(), from, to),
        market.queryFilter(market.filters.Sold(), from, to),
        gate.queryFilter(gate.filters.CapabilityGranted(), from, to),
      ];
      const results = await Promise.allSettled(queries);
      results.forEach((r, i) => {
        if (r.status !== "fulfilled") return;
        for (const ev of r.value) {
          if (i === 4) {
            const a = ev.args;
            grantByKey.set(
              (a.grantor + "|" + a.delegate + "|" + a.scope).toLowerCase(),
              a.capabilityId.toString(),
            );
            events.push({ kind: "CapabilityGranted", ev });
          } else {
            events.push({ kind: ["Inscribed", "Listed", "Delisted", "Sold"][i], ev });
          }
        }
      });
    }

    events.sort((a, b) => (b.ev.blockNumber - a.ev.blockNumber) || (b.ev.index - a.ev.index));
    const top = events.slice(0, MAX_EVENTS);
    if (!top.length) {
      feed.innerHTML = '<span class="muted">No marketplace or capability activity found in the recent blocks scanned (back to block ' +
        Math.max(0, latest - CHUNK * MAX_CHUNKS).toLocaleString() + ").</span>";
      return;
    }

    const rows = [];
    for (const { kind, ev } of top) {
      const a = ev.args;
      const block = '<span class="muted">block ' + ev.blockNumber.toLocaleString() + "</span>";
      if (kind === "CapabilityGranted") {
        rows.push('<div class="feed-item"><strong>Capability granted</strong> ' + block + "<br>" +
          "Principal <code>" + short(a.grantor) + '</code> authorized agent <code>' + short(a.delegate) + "</code><br>" +
          '<span class="muted">Scope</span> ' + esc(scopeLabel(a.scope) || a.scope.slice(0, 18) + "…") +
          ' · <span class="muted">capability</span> #' + a.capabilityId.toString() +
          ' · <span class="muted">expires</span> ' + new Date(Number(a.expiresAt) * 1000).toLocaleString() + "</div>");
        continue;
      }
      // Marketplace events: the event names the principal; the transaction
      // sender is the wallet that actually acted. They differ exactly when a
      // delegated agent wallet executed the call — and a successful delegate
      // call proves the action's scope was checked live by the gate.
      const principal = kind === "Sold" ? a.buyer : (kind === "Inscribed" ? a.principal : a.seller);
      const actor = await txSender(provider, ev.transactionHash);
      let who;
      if (!actor || actor.toLowerCase() === principal.toLowerCase()) {
        who = "by principal <code>" + short(principal) + "</code> (direct)";
      } else {
        const scopeName = MARKETPLACE_SCOPES[ACTION_SCOPE[kind]];
        const capId = grantByKey.get((principal + "|" + actor + "|" + ethers.id(scopeName)).toLowerCase());
        who = "by <strong>agent</strong> <code>" + short(actor) + '</code> acting for principal <code>' + short(principal) + "</code>" +
          '<br><span class="muted">Capability scope</span> ' + esc(scopeName) + (capId ? ' · <span class="muted">capability</span> #' + capId : "") +
          ' · <span class="muted">re-checked live by the PASS</span>';
      }
      let title = "";
      if (kind === "Inscribed") title = "<strong>Inscribed</strong> inscription #" + a.inscriptionId.toString() + " · " + esc(a.contentType) + (a.mintFeePaid > 0n ? " · mint fee " + formatBNB(a.mintFeePaid) + " BNB" : " · free Founding mint");
      if (kind === "Listed") title = "<strong>Listed</strong> inscription #" + a.inscriptionId.toString() + " for " + formatBNB(a.price) + " BNB";
      if (kind === "Delisted") title = "<strong>Delisted</strong> inscription #" + a.inscriptionId.toString();
      if (kind === "Sold") title = "<strong>Sold</strong> inscription #" + a.inscriptionId.toString() + " for " + formatBNB(a.price) + " BNB · seller <code>" + short(a.seller) + "</code> · protocol fee " + formatBNB(a.protocolFee) + " BNB";
      rows.push('<div class="feed-item">' + title + " " + block + "<br>" + who + "</div>");
    }
    feed.innerHTML = rows.join("");
  } catch (e) {
    feed.innerHTML = '<span class="err">Activity feed unavailable from this RPC right now: ' + esc(e.message) + "</span>";
  }
}

// ---------------------------------------------------------------------------
// Agent layer 2 — delegations of the connected principal
// ---------------------------------------------------------------------------

async function loadDelegations() {
  const el = $("delegations");
  if (!myAddress) { el.innerHTML = '<span class="muted">Connect your wallet to see the capabilities you have granted to agents.</span>'; return; }
  if (!GATE_ADDRESS) return;
  el.innerHTML = '<span class="muted">Reading your capabilities from the gate…</span>';
  try {
    const gate = gateContract(readProvider());
    const total = Number(await gate.totalCapabilityGrants());
    const mine = [];
    for (let start = 1; start <= total; start += 25) {
      const batch = [];
      for (let id = start; id < Math.min(start + 25, total + 1); id++) {
        batch.push(gate.capabilityOf(id).then((c) => ({ id, c })).catch(() => null));
      }
      for (const row of await Promise.all(batch)) {
        if (row && row.c.grantor.toLowerCase() === myAddress.toLowerCase()) mine.push(row);
      }
    }
    if (!mine.length) {
      el.innerHTML = '<span class="muted">You have not granted any capabilities yet. Grant one from the ' +
        '<a href="./agent-id-demo.html">gate demo (step 4)</a> — e.g. <code>bip4444:marketplace:buy</code> to an agent wallet — and it will appear here.</span>';
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    const rows = [];
    for (const { id, c } of mine.reverse()) {
      const expired = Number(c.expiresAt) <= now;
      const live = !c.revoked && !expired
        ? await gate.isAuthorized(c.grantor, c.delegate, c.scope, id).catch(() => false)
        : false;
      rows.push('<div class="feed-item"><strong>Capability #' + id + "</strong> " +
        (live ? '<span class="badge ok">live — PASS authorizes it now</span>'
          : c.revoked ? '<span class="badge err">revoked</span>'
          : expired ? '<span class="badge err">expired</span>'
          : '<span class="badge err">not authorized (fail-closed)</span>') + "<br>" +
        '<span class="muted">Agent (grantee)</span> <code>' + c.delegate + "</code><br>" +
        '<span class="muted">Scope</span> ' + esc(scopeLabel(c.scope) || c.scope) + "<br>" +
        '<span class="muted">Expires</span> ' + new Date(Number(c.expiresAt) * 1000).toLocaleString() +
        (c.parentId > 0n ? '<br><span class="muted">Sub-delegation of capability</span> #' + c.parentId.toString() : "") +
        "</div>");
    }
    el.innerHTML = rows.join("");
  } catch (e) {
    el.innerHTML = '<span class="err">' + esc(e.message) + "</span>";
  }
}

// ---------------------------------------------------------------------------
// Writes (operator path, capabilityId 0 — same pattern as the gate demo)
// ---------------------------------------------------------------------------

async function sendMarket(method, args, opts, el, okMsg) {
  try {
    const market = marketplaceContract(signer);
    const tx = await market[method](...args, opts || {});
    el.innerHTML = "Transaction sent: <code>" + tx.hash + "</code> — waiting for confirmation…";
    await tx.wait();
    el.innerHTML = '<span class="ok">✓ ' + okMsg + "</span>";
    await loadStatsAndGrid();
    await loadFeed();
    await refreshPending();
    await refreshPassBadges();
  } catch (e) { el.innerHTML = '<span class="err">' + esc(e.shortMessage || e.message) + "</span>"; }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

if (!deployed) {
  $("deployNotice").style.display = "block";
  $("deployNotice").innerHTML = "<strong>Contracts not deployed yet.</strong> The gate and marketplace addresses are not set in " +
    "<code>public/js/agent-id-gate.js</code>, so this market is intentionally empty: no listings, no stats, no activity are shown — " +
    "nothing here is simulated. Once <code>GATE_ADDRESS</code> and <code>MARKETPLACE_ADDRESS</code> are filled in after deployment, " +
    "every number, card and feed entry on this page is read live from BNB Smart Chain.";
  $("inscribeBtn").disabled = true;
  $("withdrawBtn").disabled = true;
} else {
  $("contractLinks").innerHTML =
    'Gate: <a href="https://bscscan.com/address/' + GATE_ADDRESS + '" target="_blank" rel="noopener"><code>' + short(GATE_ADDRESS) + "</code></a> · " +
    'Marketplace: <a href="https://bscscan.com/address/' + MARKETPLACE_ADDRESS + '" target="_blank" rel="noopener"><code>' + short(MARKETPLACE_ADDRESS) + "</code></a>";
  loadStatsAndGrid();
  loadFeed();
  loadDelegations();
}
