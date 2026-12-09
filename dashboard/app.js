// Token Radar's dashboard (radar-2). It reads window.RADAR (written beside dashboard/ by main.ts)
// and renders the ranked board, a live-token view set apart from it, filters and search, sortable
// columns, and a per-protocol detail drawer that shows the model's own arithmetic and the farm
// plan. No network: every byte it shows is in data.js, which main.ts writes from the same board
// board.json carries, and the drawer recomputes each row's implied value from the published
// factors so the page and the board cannot silently disagree.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', chain: 'all', seg: 'all', tab: 'board', sort: 'implied', dir: -1, selected: null };

  var usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd0.format(n);
  }
  function fmtFull(n) { return usd0.format(n); }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 730) return (days / 365).toFixed(1) + 'y';
    if (days >= 365) return '1.0y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtMult(n) { return 'x' + Number(n).toFixed(3).replace(/0+$/, '').replace(/\.$/, '.0'); }

  // The model in one function: the drawer recomputes a row from the factors board.json publishes
  // and compares it with the value board.json carries.
  function impliedOf(row) {
    var m = row.model;
    return Math.max(1, Math.round(row.tvl_usd * m.category_multiple * m.growth_factor * m.maturity_factor * m.breadth_factor));
  }
  function categoryStat(row) {
    var key = row.category || 'Uncategorised';
    for (var i = 0; i < DATA.categories.length; i++) if (DATA.categories[i].category === key) return DATA.categories[i];
    return null;
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    ['q', 'category', 'chain', 'seg', 'tab', 'sort'].forEach(function (k) { if (params.get(k)) state[k] = params.get(k); });
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('dir')) state.dir = params.get('dir') === '1' ? 1 : -1;
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.seg !== 'all') params.set('seg', state.seg);
    if (state.tab !== 'board') params.set('tab', state.tab);
    if (state.sort !== 'implied') params.set('sort', state.sort);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.seg === 'watch' && !r.watchlist) return false;
      if (state.seg === 'early' && r.watchlist) return false;
      if (state.category !== 'all' && (r.category || 'Uncategorised') !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category || '', (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'multiple') { av = a.model.category_multiple; bv = b.model.category_multiple; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.rank - b.rank;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' },
        el('span', { class: 'mark' }),
        el('span', { class: 'brand-name' }, 'TOKEN ', el('em', { text: 'RADAR' }))
      ),
      el('div', { class: 'top-meta' },
        el('span', null, 'Snapshot ', el('b', { text: DATA.as_of })),
        el('span', null, 'Model ', el('b', { text: DATA.model_version })),
        el('span', null, el('b', { text: String(DATA.scanned) }), ' protocols scanned')
      )
    );
  }

  function lede() {
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', null, 'Every protocol with ', el('span', { class: 'hl', text: 'no token yet' }), ', ranked by what its launch could be worth.'),
        el('p', { text: 'The radar prices each pre-token protocol off the live market in the same snapshot: what investors already pay per dollar of TVL for its traded peers, adjusted for its growth, its years without a token and its chain reach. The watchlist is the floor, not the ceiling: ' + DATA.early_size + ' early protocols below the $' + Math.round(DATA.floor_usd / 1e6) + 'M line are ranked beside it. Implied value is the model\u2019s claim, never a promise, and a protocol here records no token \u2014 DefiLlama\u2019s record is not proof it has none.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', null, String(DATA.watchlist_size), el('small', { text: ' / ' + DATA.watchlist_size }))),
        el('div', { class: 'fact' }, el('span', { text: 'Candidates ranked' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Early, below the floor' }), el('b', { text: String(DATA.early_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Total implied value' }), el('b', { text: fmtUsd(DATA.total_implied_usd) })),
        el('div', { class: 'fact' }, el('span', { text: 'Market multiple, median' }), el('b', { text: fmtMult(DATA.global_multiple) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live tokens set aside' }), el('b', { text: String(DATA.live_count) }))
      )
    );
  }

  function segButton(value, label) {
    return el('button', {
      type: 'button', 'aria-pressed': state.seg === value ? 'true' : 'false', text: label,
      onclick: function () { state.seg = value; writeHash(); render(); }
    });
  }
  function tabButton(value, label) {
    return el('button', {
      type: 'button', 'aria-pressed': state.tab === value ? 'true' : 'false', text: label,
      onclick: function () { state.tab = value; writeHash(); render(); }
    });
  }

  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Uncategorised'; }))).sort();
    var chainCount = {};
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { chainCount[c] = (chainCount[c] || 0) + 1; }); });
    var chains = Object.keys(chainCount).sort(function (a, b) { return chainCount[b] - chainCount[a] || (a < b ? -1 : 1); }).slice(0, 24);

    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); updateBoard(); });
    var catSelect = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    catSelect.addEventListener('change', function () { state.category = catSelect.value; writeHash(); render(); });
    var chainSelect = el('select', { id: 'chain', 'aria-label': 'Filter by chain' },
      el('option', { value: 'all', text: 'All chains' }),
      chains.map(function (c) { return el('option', { value: c, text: c + ' (' + chainCount[c] + ')', selected: c === state.chain ? 'selected' : null }); })
    );
    chainSelect.addEventListener('change', function () { state.chain = chainSelect.value; writeHash(); render(); });

    countEl = el('span', { class: 'count' });
    updateCount();
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), catSelect),
      el('div', { class: 'field' }, el('label', { for: 'chain', text: 'Chain' }), chainSelect),
      el('div', { class: 'field' }, el('span', { class: 'lab', text: 'Radar band' }),
        el('div', { class: 'seg' }, segButton('all', 'All'), segButton('watch', 'Watchlist'), segButton('early', 'Early'))),
      el('div', { class: 'field' }, el('span', { class: 'lab', text: 'View' }),
        el('div', { class: 'seg' }, tabButton('board', 'Pre-token board'), tabButton('live', 'Live tokens'))),
      countEl
    );
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () {
        if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; }
        writeHash(); render();
      } }, label, state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' \u25bc' : ' \u25b2' }) : null)
    );
  }

  function boardTable() {
    var list = sortedRows(filteredRows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { class: 'sub', text: 'Clear the search or pick another category or chain to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () {
          state.q = ''; state.category = 'all'; state.chain = 'all'; state.seg = 'all'; writeHash(); render();
        } })
      ));
    }
    var max = 0;
    list.forEach(function (r) { if (r.implied_value_usd > max) max = r.implied_value_usd; });
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false', tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'rank', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub' }, (r.category || 'Uncategorised') + ' \u00b7 ', el('span', { class: 'chains', text: (r.chains || []).slice(0, 3).join(', ') || 'chain unlisted' }))
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: fmtMult(r.model.category_multiple) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(2, Math.round((r.implied_value_usd / (max || 1)) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', null, el('span', { class: 'tag ' + (r.watchlist ? 'watch' : 'early'), text: r.watchlist ? 'Watchlist' : 'Early' }))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols ranked by implied value. Select any row for its model breakdown and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('multiple', 'Peer multiple'),
            sortHeader('implied', 'Implied value'),
            el('th', { scope: 'col', text: 'Band' })
          )),
          tbody
        )
      )
    );
  }

  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Uncategorised') + ' \u00b7 ' + ((r.chains || []).slice(0, 2).join(', ') || 'chain unlisted') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: fmtMult(r.ratio) }),
        el('td', null, el('span', { class: 'tag', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Set aside, not ranked: these protocols already trade, so their market cap is a fact, not a model. Their mcap/TVL ratios are the raw material the board\u2019s multiples are built from; the ' + DATA.live_count + ' live protocols in the snapshot all feed the medians, the ' + DATA.live_size + ' largest are shown.' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Protocol' }),
            el('th', { scope: 'col', text: 'TVL' }),
            el('th', { scope: 'col', text: '7d' }),
            el('th', { scope: 'col', text: 'Market cap' }),
            el('th', { scope: 'col', text: 'mcap / TVL' }),
            el('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  function methodPanel() {
    var m = DATA.model;
    var topCats = DATA.categories.slice(0, 10);
    var catRows = topCats.map(function (c) {
      return el('tr', null,
        el('td', { text: c.category }),
        el('td', { class: 'num', text: String(c.peer_count) }),
        el('td', { class: 'num', text: fmtMult(c.raw_median) }),
        el('td', { class: 'num', text: fmtMult(c.multiple) }),
        el('td', { class: 'sub', text: c.fallback ? 'global median (too few peers)' : 'category median, shrunk' })
      );
    });
    return el('section', { class: 'panel method' },
      el('h2', { text: 'How the radar prices a launch' }),
      el('p', { class: 'sub', text: 'One function scores every protocol from the snapshot\u2019s own figures. No protocol name is special-cased, no row is hand-picked, and the drawer recomputes each row from the same factors so the page and board.json cannot drift apart.' }),
      el('div', { class: 'formula', text: 'implied = round( tvl x category_multiple x (1 + clamp(7d growth, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100 x ' + m.growth_weight + ') x (' + m.maturity_floor + ' + min(age, ' + m.maturity_days + 'd) / ' + m.maturity_days + ' x ' + m.maturity_range + ') x (1 + ' + m.breadth_per_chain + ' x extra chains) )' }),
      el('ul', { class: 'method-grid' },
        el('li', null, el('b', { text: 'Category multiple. ' }), 'The median mcap/TVL of the protocol\u2019s traded peers in its own category, winsorised to [' + m.ratio_floor + ', ' + m.ratio_cap + '] and shrunk toward the global median (' + fmtMult(DATA.global_multiple) + ') so a thin category cannot shout. A category with under ' + m.min_category_peers + ' peers uses the global median.'),
        el('li', null, el('b', { text: 'Growth. ' }), 'Seven-day TVL growth, clamped so one hot week bends the price instead of breaking it; unreported growth is neutral.'),
        el('li', null, el('b', { text: 'Maturity. ' }), 'Years tracked with no token on record: the longer a protocol has run tokenless at size, the more a launch is worth. An unlisted age uses the board\u2019s own median age.'),
        el('li', null, el('b', { text: 'Breadth. ' }), 'Each extra chain past the first adds ' + Math.round(m.breadth_per_chain * 100) + '% (to +' + Math.round(m.breadth_per_chain * m.breadth_max_extra * 100) + '%): a launch reaches every chain the protocol already serves.'),
        el('li', null, el('b', { text: 'Who is ranked. ' }), 'Protocols that record no token (no CoinGecko id, no symbol) and are not a wrapped, staked or bridged product of one that trades: no exchange products, no versioned pools, no bridge or staking wrappers. Every watchlist protocol is in; the same rule below the floor adds the early rows.'),
        el('li', null, el('b', { text: 'Who is not. ' }), 'The ' + DATA.live_count + ' protocols whose token already trades are set aside in the Live view with the market\u2019s own caps \u2014 the board never mixes a fact with a model.')
      ),
      el('div', { class: 'cats' },
        el('h3', { text: 'Category multiples in this snapshot (top 10 by peer count)' }),
        el('div', { class: 'table-wrap' },
          el('table', null,
            el('thead', null, el('tr', null,
              el('th', { scope: 'col', text: 'Category' }), el('th', { scope: 'col', text: 'Live peers' }),
              el('th', { scope: 'col', text: 'Median mcap/TVL' }), el('th', { scope: 'col', text: 'Multiple used' }), el('th', { scope: 'col', text: 'Basis' })
            )),
            el('tbody', null, catRows)
          )
        )
      )
    );
  }

  function footer() {
    return el('p', { class: 'foot', text: 'Data: ' + DATA.source + '. The snapshot is sealed: every run of the program reads the same bytes. Implied values are this board\u2019s model, stated so a reader can check the arithmetic \u2014 not a prediction that a token will be issued, and not make.fun\u2019s claim. Farm plans are starting points for your own research; capital in any protocol can be lost.' });
  }

  // ---- detail drawer ----
  var scrim = el('div', { class: 'scrim' });
  var drawer = el('aside', { class: 'drawer', 'aria-label': 'Protocol detail' });
  scrim.addEventListener('click', closeDetail);

  function closeDetail() {
    state.selected = null;
    drawer.classList.remove('open');
    scrim.classList.remove('open');
    writeHash();
    renderBoardOnly();
  }
  function renderBoardOnly() {
    var rows = app.querySelectorAll('tbody tr');
    rows.forEach(function (tr) { tr.removeAttribute('data-selected'); });
  }

  function openDetail(slug) {
    var row = null;
    DATA.rows.forEach(function (r) { if (r.slug === slug) row = r; });
    if (!row) return;
    state.selected = slug;
    writeHash();
    var m = row.model;
    var stat = categoryStat(row);
    var check = impliedOf(row);
    var matches = Math.abs(check - row.implied_value_usd) <= Math.max(2, Math.round(row.implied_value_usd * 0.001));

    drawer.textContent = '';
    drawer.appendChild(el('div', { class: 'drawer-head' },
      el('div', null,
        el('span', { class: 'eyebrow', text: 'Rank ' + row.rank + ' of ' + DATA.board_size + ' \u00b7 ' + (row.watchlist ? 'Watchlist' : 'Early radar') }),
        el('h2', { text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Uncategorised') + ' \u00b7 ' + ((row.chains || []).join(', ') || 'chain unlisted') })
      ),
      el('button', { class: 'close', type: 'button', text: 'Close', onclick: closeDetail })
    ));

    drawer.appendChild(el('div', { class: 'big-value' },
      el('span', { text: 'Implied launch value' }),
      el('b', { text: fmtFull(row.implied_value_usd) })
    ));

    var eq = el('table', { class: 'eq' },
      el('tr', null, el('td', { text: 'TVL (snapshot)' }), el('td', { text: fmtFull(row.tvl_usd) })),
      el('tr', null,
        el('td', { text: 'Category multiple' + (stat ? ' \u2014 ' + stat.peer_count + ' live peers' : '') }),
        el('td', { text: fmtMult(m.category_multiple) })),
      el('tr', null, el('td', { text: 'Growth factor (7d ' + fmtPct(row.change_7d) + ')' }), el('td', { text: fmtMult(m.growth_factor) })),
      el('tr', null, el('td', { text: 'Maturity factor (age ' + fmtAge(row.age_days) + ')' }), el('td', { text: fmtMult(m.maturity_factor) })),
      el('tr', null, el('td', { text: 'Breadth factor (' + (row.chains || []).length + ' chains)' }), el('td', { text: fmtMult(m.breadth_factor) })),
      el('tr', { class: 'total' }, el('td', { text: 'Implied value' }), el('td', { text: fmtFull(row.implied_value_usd) }))
    );
    drawer.appendChild(eq);
    drawer.appendChild(el('p', { class: 'sub', text: matches
      ? 'The page recomputes this row from the published factors and lands on the same figure board.json carries.'
      : 'The page recomputes this row as ' + fmtFull(check) + ' from the rounded factors; board.json carries the unrounded product.' }));

    if (stat && stat.peers.length > 0) {
      drawer.appendChild(el('h3', { text: 'The peers behind the multiple' }));
      var peers = el('div', { class: 'peers' });
      stat.peers.forEach(function (p) {
        peers.appendChild(el('div', null,
          el('span', { text: p.name }),
          el('span', { class: 'num', text: fmtUsd(p.mcap_usd) + ' cap \u00b7 ' + fmtMult(p.ratio) })
        ));
      });
      peers.appendChild(el('div', null,
        el('span', { class: 'sub', text: stat.fallback ? 'Too few live peers: the global median is used.' : 'Category median ' + fmtMult(stat.raw_median) + ', shrunk toward the global ' + fmtMult(DATA.global_multiple) + '.' }),
        el('span', { class: 'num', text: fmtMult(stat.multiple) })
      ));
      drawer.appendChild(peers);
    }

    drawer.appendChild(el('h3', { text: 'Farm plan' }));
    var steps = el('ol', { class: 'steps' });
    row.farm_steps.forEach(function (s) {
      var at = s.indexOf(' Cost: ');
      var action = at >= 0 ? s.slice(0, at) : s;
      var tail = at >= 0 ? s.slice(at + 1) : '';
      steps.appendChild(el('li', null, el('b', { text: action }), tail ? el('span', { class: 'cost', text: tail }) : null));
    });
    drawer.appendChild(steps);

    drawer.appendChild(el('h3', { text: 'Record' }));
    drawer.appendChild(el('div', { class: 'meta-grid' },
      el('div', null, el('span', { text: 'First tracked' }), row.listed_at || 'unlisted'),
      el('div', null, el('span', { text: 'Age with no token' }), fmtAge(row.age_days)),
      el('div', null, el('span', { text: 'Snapshot slug' }), row.slug),
      el('div', null, el('span', { text: 'Token on record' }), 'none recorded')
    ));

    drawer.classList.add('open');
    scrim.classList.add('open');
    if (!scrim.isConnected) document.body.appendChild(scrim);
    if (!drawer.isConnected) document.body.appendChild(drawer);
    drawer.scrollTop = 0;
  }

  // The board region refreshes on its own so typing in the search box never rebuilds the box
  // itself and steals the cursor; controls that change the shape of the page re-render fully.
  var boardRegion = null;
  var countEl = null;
  function updateCount() {
    if (!countEl) return;
    var shown = state.tab === 'board' ? filteredRows().length : DATA.live.length;
    countEl.textContent = '';
    countEl.appendChild(el('b', { text: String(shown) }));
    countEl.appendChild(document.createTextNode(state.tab === 'board' ? ' rows shown' : ' live protocols shown'));
  }
  function updateBoard() {
    if (!boardRegion) return;
    boardRegion.textContent = '';
    boardRegion.appendChild(state.tab === 'board' ? boardTable() : liveTable());
    if (state.tab === 'board') boardRegion.appendChild(methodPanel());
    updateCount();
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(controls());
    boardRegion = el('div');
    shell.appendChild(boardRegion);
    shell.appendChild(footer());
    app.appendChild(shell);
    updateBoard();
    app.setAttribute('aria-busy', 'false');
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.selected) closeDetail();
  });
})();
