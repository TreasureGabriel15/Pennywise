const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let token = localStorage.getItem("pw_token");
let email = localStorage.getItem("pw_email") || "";
let cur = localStorage.getItem("pw_cur") || "$";
let registering = false, txType = "expense", data = null;

const fmt = n => cur + Number(n).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const PAL = ["#7e9d84", "#d99a86", "#8aa4c8", "#c9b36b", "#a98fc0", "#6fb0a5", "#c98aa0"];
const colorOf = n => PAL[[...n].reduce((a, c) => a + c.charCodeAt(0), 0) % PAL.length];
const pill = n => `<span class="pill"><i style="background:${colorOf(n)}"></i>${esc(n)}</span>`;

let toastTimer;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 2400); }

async function api(path, opt = {}) {
  const res = await fetch("/api" + path, {
    method: opt.method || "GET",
    headers: {"Content-Type": "application/json", ...(token ? {Authorization: "Bearer " + token} : {})},
    body: opt.body ? JSON.stringify(opt.body) : undefined,
  });
  if (res.status === 401 && token && !path.startsWith("/auth")) { logout(); throw new Error("Please log in again"); }
  if (!res.ok) {
    let msg = "Something went wrong";
    try { const j = await res.json(); msg = typeof j.detail === "string" ? j.detail : "Please check what you entered"; } catch (e) {}
    throw new Error(msg);
  }
  return res.status === 204 ? null : res.json();
}

/* ---------- auth ---------- */
function show(loggedIn) { $("auth").hidden = loggedIn; $("app").hidden = !loggedIn; }
function logout() { token = null; localStorage.removeItem("pw_token"); show(false); }
$("logout").onclick = logout;
$("authToggle").onclick = () => {
  registering = !registering;
  $("authTitle").textContent = registering ? "Create your account" : "Welcome back";
  $("authBtn").textContent = registering ? "Create account" : "Log in";
  $("authToggle").textContent = registering ? "Have an account? Log in" : "New here? Create an account";
  $("password").autocomplete = registering ? "new-password" : "current-password";
  $("authErr").textContent = "";
};
$("authForm").onsubmit = async ev => {
  ev.preventDefault();
  try {
    const r = await api("/auth/" + (registering ? "register" : "login"), {method: "POST", body: {email: $("email").value, password: $("password").value}});
    token = r.token; email = r.email;
    localStorage.setItem("pw_token", token); localStorage.setItem("pw_email", email);
    $("password").value = ""; start();
  } catch (e) { $("authErr").textContent = e.message; }
};

/* ---------- views ---------- */
const TITLES = {dashboard: "Dashboard", plan: "Spending list", transactions: "Transactions"};
function route() {
  const v = TITLES[location.hash.slice(1)] ? location.hash.slice(1) : "dashboard";
  Object.keys(TITLES).forEach(k => {
    $("v-" + k).hidden = k !== v;
    document.querySelector(`[data-view="${k}"]`).classList.toggle("active", k === v);
  });
  $("title").textContent = TITLES[v];
}
window.addEventListener("hashchange", route);

const txRows = list => `<div class="table-scroll"><table><thead><tr><th>TRANSACTION</th><th>CATEGORY</th><th>DATE</th><th style="text-align:right">AMOUNT</th><th></th></tr></thead><tbody>${list.map(t => `
  <tr><td><div class="tx-name"><span class="type-icon ${t.type}">${t.type === "income" ? "↗" : "↘"}</span><div><strong>${esc(t.description || t.category)}</strong><small>${t.type === "income" ? "Income" : "Expense"}</small></div></div></td>
  <td>${pill(t.category)}</td><td>${esc(t.date)}</td>
  <td class="amount ${t.type}">${t.type === "income" ? "+" : "−"}${fmt(t.amount)}</td>
  <td><button class="del" data-deltx="${t.id}" aria-label="Delete transaction">Delete</button></td></tr>`).join("")}</tbody></table></div>`;
const empty = (title, text) => `<div class="empty-state"><b>${title}</b><p>${text}</p></div>`;

async function refresh() {
  const m = $("month").value;
  const [s, tx, plan] = await Promise.all([api("/summary?month=" + m), api("/transactions?month=" + m), api("/plan?month=" + m)]);
  data = {s, tx, plan};
  const [y, mo] = m.split("-");
  $("monthName").textContent = new Date(+y, +mo - 1, 1).toLocaleString(undefined, {month: "long", year: "numeric"});

  $("sBal").textContent = fmt(s.income - s.expense);
  $("sInc").textContent = fmt(s.income);
  $("sExp").textContent = fmt(s.expense);
  $("iLeft").textContent = fmt(s.left_after_plan);
  $("iLeft").className = "insight-number " + (s.left_after_plan < 0 ? "expense-text" : "");
  const total = s.expense + s.still_planned;
  $("iBar").style.width = (total ? Math.min(100, s.expense / total * 100) : 0) + "%";
  $("iSpent").textContent = fmt(s.expense);
  $("iPlanned").textContent = fmt(s.still_planned);

  const cats = new Set([...tx.map(t => t.category), ...plan.map(p => p.category), "Food", "Transport", "Housing", "Bills", "Health", "Fun", "Salary"]);
  $("cats").innerHTML = [...cats].map(c => `<option value="${esc(c)}">`).join("");

  $("recent").innerHTML = tx.length ? txRows(tx.slice(0, 5)) : empty("Nothing here yet", "Add your first transaction to see it appear.");
  $("txAll").innerHTML = tx.length ? txRows(tx) : empty("No transactions this month", "Use Add transaction to record income or spending.");
  $("txCount").textContent = tx.length + (tx.length === 1 ? " transaction" : " transactions") + " this month";

  $("bars").innerHTML = s.by_category.length ? s.by_category.map(([n, v]) => `<div class="breakdown-row"><span>${esc(n)}</span>
    <div class="breakdown-track"><i style="width:${(v / s.expense * 100).toFixed(1)}%;background:${colorOf(n)}"></i></div><strong>${fmt(v)}</strong></div>`).join("")
    : empty("No spending yet", "Your categories will show here once you log an expense.");

  $("plan").innerHTML = plan.length ? plan.map(p => p.done
    ? `<div class="plan-row done"><div class="m"><strong>${esc(p.title)}</strong><small>${esc(p.category)} · planned ${fmt(p.planned)}</small></div><span class="tag">Spent ${fmt(p.actual)}</span></div>`
    : `<div class="plan-row"><div class="m"><strong>${esc(p.title)}</strong><small>${esc(p.category)} · planned ${fmt(p.planned)}</small></div>
        <input type="number" step="0.01" min="0.01" placeholder="${p.planned}" aria-label="Actual amount for ${esc(p.title)}">
        <button class="primary-btn" data-spend="${p.id}">Mark spent</button><button class="del" data-delplan="${p.id}" aria-label="Remove ${esc(p.title)}">Remove</button></div>`).join("")
    : empty("Your list is empty", "Add what you plan to buy this month. Mark each item as spent and it’s counted.");

  const max = Math.max(1, ...s.trend.map(x => Math.max(x.income, x.expense)));
  $("trend").innerHTML = `<line x1="0" y1="165" x2="420" y2="165" stroke="#eceae5"/>` + s.trend.map((x, k) => {
    const gx = k * 70 + 10, hi = x.income / max * 140, he = x.expense / max * 140;
    const [yy, mm] = x.month.split("-");
    return `<rect x="${gx}" y="${165 - hi}" width="22" height="${hi}" rx="4" fill="#6e9a7b"/>
            <rect x="${gx + 26}" y="${165 - he}" width="22" height="${he}" rx="4" fill="#e0a592"/>
            <text x="${gx + 24}" y="185" text-anchor="middle">${new Date(+yy, +mm - 1, 1).toLocaleString(undefined, {month: "short"})}</text>`;
  }).join("");
}
const safe = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };

/* ---------- actions ---------- */
$("planForm").onsubmit = safe(async ev => {
  ev.preventDefault();
  await api("/plan", {method: "POST", body: {month: $("month").value, title: $("pTitle").value, category: $("pCat").value, planned: +$("pAmt").value}});
  ev.target.reset(); await refresh(); toast("Added to your list");
});
document.addEventListener("click", safe(async ev => {
  const b = ev.target.closest("button"); if (!b) return;
  if (b.dataset.spend) {
    const v = b.parentElement.querySelector("input").value;
    await api(`/plan/${b.dataset.spend}/spend`, {method: "POST", body: {actual: v ? +v : null}}); await refresh(); toast("Marked as spent");
  } else if (b.dataset.delplan) { await api("/plan/" + b.dataset.delplan, {method: "DELETE"}); await refresh(); toast("Removed from list"); }
  else if (b.dataset.deltx) { await api("/transactions/" + b.dataset.deltx, {method: "DELETE"}); await refresh(); toast("Transaction deleted"); }
  else if (b.dataset.type) {
    txType = b.dataset.type;
    document.querySelectorAll(".type-switch button").forEach(x => x.className = x.dataset.type === txType ? `selected ${txType}-selected` : "");
  }
}));

/* add-transaction modal */
const openModal = () => { $("tDate").value = today(); $("txErr").textContent = ""; $("modal").hidden = false; $("tAmt").focus(); };
const closeModal = () => { $("modal").hidden = true; $("txForm").reset(); };
$("addBtn").onclick = openModal; $("closeModal").onclick = closeModal; $("cancelModal").onclick = closeModal;
$("modal").addEventListener("click", ev => { if (ev.target === $("modal")) closeModal(); });
document.addEventListener("keydown", ev => { if (ev.key === "Escape" && !$("modal").hidden) closeModal(); });
$("txForm").onsubmit = async ev => {
  ev.preventDefault();
  try {
    await api("/transactions", {method: "POST", body: {type: txType, amount: +$("tAmt").value, category: $("tCat").value.trim(), description: $("tDesc").value, date: $("tDate").value}});
    $("month").value = $("tDate").value.slice(0, 7);
    closeModal(); await refresh(); toast("Transaction added");
  } catch (e) { $("txErr").textContent = e.message; }
};

$("month").onchange = safe(refresh);
$("cur").onchange = safe(() => { cur = $("cur").value; localStorage.setItem("pw_cur", cur); return refresh(); });

function start() {
  show(true); route();
  $("who").textContent = email;
  $("month").value = $("month").value || today().slice(0, 7);
  $("cur").value = cur;
  safe(refresh)();
}
token ? start() : show(false);
