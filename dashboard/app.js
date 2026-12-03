// Token Radar dashboard: sortable / filterable board + detail view, no network.
// Reads window.TOKEN_RADAR (written by main.ts from the same board.json).
(function () {
  var D = window.TOKEN_RADAR;
  if (!D) { document.getElementById('meta').textContent = 'No data loaded.'; return; }
  var rows = D.rows_data;
  var live = D.live || [];
  var $ = function (id) { return document.getElementById(id); };

  var money = function (n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return '$' + n;
  };
  var pct = function (v) {
    if (v === null || v === undefined) return '<span class="flat">—</span>';
    var c = v > 0.5 ? 'up' : v < -0.5 ? 'down' : 'flat';
    return '<span class="' + c + '">' + (v > 0 ? '+' : '') + v.toFixed(1) + '%</span>';
  };
  var age = function (d) {
    if (d === null || d === undefined) return '—';
    if (d < 30) return d + 'd';
    if (d < 365) return (d / 30).toFixed(0) + 'mo';
    return (d / 365).toFixed(1) + 'y';
  };
  var esc = function (s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  };
  var chainList = function (chains) {
    if (!chains || chains.length === 0) return '—';
    if (chains.length <= 6) return chains.join(', ');
    return chains.slice(0, 6).join(', ') + ' +' + (chains.length - 6) + ' more';
  };

  $('meta').textContent = rows.length + ' pre-token protocols ranked · ' +
    D.watchlist_size + ' on the watchlist · snapshot ' + D.as_of +
    ' · floor $' + (D.floor_usd / 1e6) + 'M TVL';
  $('asof').textContent = D.as_of;
  $('footrows').textContent = rows.length + ' pre-token protocols ranked';

  // Filter options from the data itself.
  var cats = {}, chains = {};
  rows.forEach(function (r) { if (r.category) cats[r.category] = 1; r.chains.forEach(function (c) { chains[c] = 1; }); });
  Object.keys(cats).sort().forEach(function (c) { $('cat').appendChild(new Option(c, c)); });
  Object.keys(chains).sort().forEach(function (c) { $('chain').appendChild(new Option(c, c)); });

  var sortKey = 'implied_value_usd', sortDir = -1;
  var state = { q: '', cat: '', chain: '', status: 'pre' };

  function filtered() {
    var q = state.q.trim().toLowerCase();
    return rows.filter(function (r) {
      if (state.status === 'watch' && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (q && (r.name + ' ' + r.slug).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) {
      var x = a[sortKey], y = b[sortKey];
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      return (x < y ? -1 : x > y ? 1 : a.rank - b.rank) * sortDir;
    });
  }

  function render() {
    if (state.status === 'live') {
      $('rows').innerHTML = live.map(function (r, i) {
        return '<tr><td class="rank">' + (i + 1) + '</td><td><span class="name">' + esc(r.name) +
          '</span><span class="slug">' + esc(r.slug) + ' · token trades</span></td><td>' + esc(r.category || '—') +
          '</td><td>' + esc(r.chains ? r.chains.join(', ') : '—') + '</td><td class="num">' + money(r.tvl_usd) +
          '</td><td class="num">' + pct(r.change_7d) + '</td><td class="num">—</td><td class="num">' + money(r.mcap_usd) + '</td></tr>';
      }).join('');
      $('count').textContent = live.length + ' already-trading protocols (market cap shown, not implied value)';
      $('empty').hidden = true;
      return;
    }
    var list = filtered();
    $('rows').innerHTML = list.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '"><td class="rank">' + r.rank + '</td><td><span class="name">' + esc(r.name) +
        '</span><span class="slug">' + esc(r.slug) + (r.watchlist ? ' · <span class="watch">WATCHLIST</span>' : '') + '</span></td><td>' +
        esc(r.category || '—') + '</td><td>' + esc(r.chains.slice(0, 3).join(', ')) + '</td><td class="num">' + money(r.tvl_usd) +
        '</td><td class="num">' + pct(r.change_7d) + '</td><td class="num">' + age(r.age_days) +
        '</td><td class="num"><b>' + money(r.implied_value_usd) + '</b></td></tr>';
    }).join('');
    $('count').textContent = list.length + ' of ' + rows.length + ' shown';
    $('empty').hidden = list.length > 0;
  }

  function showDetail(slug) {
    var r = null;
    rows.forEach(function (x) { if (x.slug === slug) r = x; });
    var el = $('detail');
    if (!r) { el.hidden = true; return; }
    var m = r.model;
    el.innerHTML = '<button class="close" id="closeDetail">Close ×</button>' +
      '<h2>' + esc(r.name) + ' <small>#' + r.rank + ' · ' + esc(r.slug) + (r.watchlist ? ' · <span class="watch">WATCHLIST</span>' : '') + '</small></h2>' +
      '<p style="color:var(--muted)">Records no token · ' + esc(r.category || 'Uncategorised') + ' · ' + esc(chainList(r.chains)) + '</p>' +
      '<div class="facts"><span>Implied value<b>' + money(r.implied_value_usd) + '</b></span>' +
      '<span>TVL<b>' + money(r.tvl_usd) + '</b></span>' +
      '<span>7-day change<b>' + (r.change_7d === null ? '—' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + '</b></span>' +
      '<span>Age<b>' + age(r.age_days) + '</b></span></div>' +
      '<h3>How to farm it</h3><ol>' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<h3>Value model</h3><p class="model">Implied value = TVL ' + money(r.tvl_usd) +
      ' × category multiple <code>' + m.multiple.toFixed(2) + '</code> (median FDV/TVL of token-bearing ' + esc(r.category || 'uncategorised') +
      ' peers in this snapshot) × growth <code>' + m.growthMult.toFixed(2) + '</code> × maturity <code>' + m.maturityMult.toFixed(2) +
      '</code> × chains <code>' + m.chainMult.toFixed(2) + '</code> × launch likelihood <code>' + m.probability.toFixed(2) + '</code>.</p>';
    el.hidden = false;
    $('closeDetail').onclick = function () { el.hidden = true; location.hash = ''; };
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // Live (already-trading) section below the board.
  $('live').innerHTML = '<h2>Already trading — not a launch, shown for comparison</h2><p style="color:var(--muted);font-size:13px">These protocols record a token that already trades, so they are not on the board. Their market caps are real; the board above is implied value only.</p>' +
    '<table><thead><tr><th>#</th><th>Protocol</th><th>Category</th><th>TVL</th><th>7d</th><th>Market cap</th></tr></thead><tbody>' +
    live.map(function (r, i) {
      return '<tr><td class="rank">' + (i + 1) + '</td><td><span class="name">' + esc(r.name) + '</span><span class="slug">' + esc(r.slug) + '</span></td><td>' +
        esc(r.category || '—') + '</td><td class="num">' + money(r.tvl_usd) + '</td><td class="num">' + pct(r.change_7d) + '</td><td class="num"><b>' + money(r.mcap_usd) + '</b></td></tr>';
    }).join('') + '</tbody></table>';

  // Events: search / filters / sorting / row click.
  $('q').addEventListener('input', function (e) { state.q = e.target.value; render(); });
  $('cat').addEventListener('change', function (e) { state.cat = e.target.value; render(); });
  $('chain').addEventListener('change', function (e) { state.chain = e.target.value; render(); });
  $('status').addEventListener('change', function (e) { state.status = e.target.value; render(); });
  document.querySelectorAll('#board th').forEach(function (th) {
    th.addEventListener('click', function () {
      var k = th.getAttribute('data-sort');
      if (sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = (k === 'name' || k === 'category') ? 1 : -1; }
      document.querySelectorAll('#board th').forEach(function (h) { h.textContent = h.textContent.replace(/ [↓↑]$/, ''); });
      th.textContent = th.textContent + (sortDir === 1 ? ' ↑' : ' ↓');
      render();
    });
  });
  $('rows').addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-slug]');
    if (tr) {
      document.querySelectorAll('#rows tr').forEach(function (x) { x.classList.remove('sel'); });
      tr.classList.add('sel');
      showDetail(tr.getAttribute('data-slug'));
    }
  });

  // Deep links for screenshots and sharing: #detail=<slug>, #category=<name>, #status=watch|live.
  function fromHash() {
    var h = new URLSearchParams(location.hash.slice(1));
    if (h.get('category')) { state.cat = h.get('category'); $('cat').value = state.cat; }
    if (h.get('chain')) { state.chain = h.get('chain'); $('chain').value = state.chain; }
    if (h.get('status')) { state.status = h.get('status'); $('status').value = state.status; }
    if (h.get('q')) { state.q = h.get('q'); $('q').value = state.q; }
    render();
    if (h.get('detail')) showDetail(h.get('detail'));
  }
  window.addEventListener('hashchange', fromHash);
  fromHash();
})();
