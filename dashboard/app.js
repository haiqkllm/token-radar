// Token Radar's dashboard. It reads window.RADAR (written beside dashboard/ by main.ts) and
// renders the ranked board, the filters, the per-protocol detail view with the model's own
// inputs and the protocol's farm plan, and the live-token table the multiples come from.
// No network: every byte it shows is in data.js.
//
// The page recomputes each row's implied value and farm plan from the snapshot figures the
// data carries, with the same derivation main.ts writes to board.json, so the page's code
// and the board's data are visibly the same arithmetic. No protocol name is special-cased.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var state = { q: '', category: 'all', chain: 'all', watchOnly: false, sort: 'implied', dir: -1, selected: null };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtRatio(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return n.toFixed(2) + 'x';
  }

  // The model in one function: TVL x the category's comps multiple x growth x age. The
  // multiple is the category's shrunk median mcap/TVL from the snapshot's live protocols,
  // which the data carries per row, so the page never needs the whole calibration.
  function impliedOf(row) {
    var m = DATA.model;
    var growth = Math.min(m.growth_cap, Math.max(m.growth_floor, row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d));
    var growthMult = 1 + (growth / 100) * m.growth_weight;
    var age = row.age_days === null || row.age_days === undefined ? m.unknown_age_days : row.age_days;
    var ageMult = m.age_floor + (Math.min(Math.max(age, 0), m.age_days) / m.age_days) * (m.age_ceiling - m.age_floor);
    return Math.max(1, Math.round(row.tvl_usd * row.category_multiple * growthMult * ageMult));
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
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

  // The farm plan is the same derivation main.ts writes to board.json: category, chains,
  // TVL and age decide the action, the capital, the hold and every cost and time. No name
  // is special-cased, and no step invents a pool, a rate or a points figure.
  function chainOf(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function capitalFor(p) {
    if (p.tvl_usd >= 1e9) return 250;
    if (p.tvl_usd >= 2.5e8) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 45;
    if (age < 180) return 90;
    if (age < 365) return 60;
    return 30;
  }
  function gasFor(chain) {
    if (chain === 'Ethereum') return 'about $6 of gas';
    if (chain === 'Solana') return 'under $0.10 of fees';
    if (chain === 'Bitcoin') return 'about $2 of fees';
    return 'under $1 of gas';
  }
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and leave the position open so it earns interest.';
    if (c.indexOf('dex') >= 0 || c.indexOf('liquidity manager') >= 0) return 'Provide $' + capital + ' of liquidity to ' + name + "'s largest pool on " + chain + ' and keep the position open.';
    if (c.indexOf('yield aggregator') >= 0 || c.indexOf('yield') >= 0) return 'Deposit $' + capital + " of USDC into " + name + "'s highest-TVL vault on " + chain + ' and hold the vault shares.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Deposit $' + capital + ' of USDC into a ' + name + ' vault on ' + chain + ' and keep the vault shares.';
    if (c.indexOf('bridge') >= 0 || c.indexOf('cross chain') >= 0) return 'Bridge $' + capital + ' of USDC into ' + chain + ' through ' + name + ', then deposit the bridged funds in its app.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return "Stake $" + capital + " of the chain's staking asset through " + name + ' and keep the receipt token.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedged position.';
    if (c.indexOf('prediction') >= 0) return 'Fund your ' + name + ' account with $' + capital + ' and take one small position on an open market.';
    if (c.indexOf('rwa') >= 0) return "Mint $" + capital + " of " + name + "'s yield-bearing asset on " + chain + ' and hold it in your wallet.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + ' and hold it.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy active.';
    if (c.indexOf('basis') >= 0) return 'Deposit $' + capital + " of USDC into " + name + "'s basis strategy on " + chain + ' and hold the position.';
    if (c.indexOf('chain') >= 0) return 'Bridge $' + capital + ' of USDC to ' + name + "'s chain and use it in one of its native apps.";
    if (c.indexOf('payment') >= 0) return 'Send $' + capital + ' through ' + name + ' on ' + chain + ' and keep the receipt for your farm log.';
    if (c.indexOf('governance') >= 0) return 'Lock $' + capital + ' of the governance asset through ' + name + ' and vote on one live proposal.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }
  function boostFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    var half = Math.max(25, Math.round(capital / 2));
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Borrow $' + half + ' against the supplied collateral on ' + name + ' and repay it the same week, so the position shows both sides of the market.';
    if (c.indexOf('dex') >= 0 || c.indexOf('liquidity manager') >= 0) return 'Swap $' + half + ' through ' + name + ' on ' + chain + ' once a week, in a pair the pool already trades.';
    if (c.indexOf('yield') >= 0 || c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Move $' + half + ' into a second ' + name + ' vault on ' + chain + ' so the wallet touches two of its products.';
    if (c.indexOf('bridge') >= 0 || c.indexOf('cross chain') >= 0) return 'Bridge $' + half + ' back the other way through ' + name + ' once, so the wallet shows a round trip.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'Restake the receipt token ' + name + ' gives you, if its app offers it, and keep the new receipt.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Close the hedge and open a fresh one half the size, so the account shows repeated trading.';
    if (c.indexOf('prediction') >= 0) return 'Settle the first position, then take a second one half the size on a different market.';
    if (c.indexOf('rwa') >= 0) return 'Mint another $' + half + ' of the yield asset a week later and hold both lots together.';
    if (c.indexOf('stable') >= 0) return 'Use $' + half + " of the stable asset in one of " + name + "'s own pools on " + chain + '.';
    if (c.indexOf('insurance') >= 0) return 'File a test claim check on the ' + name + ' policy page, without filing a real claim.';
    if (c.indexOf('basis') >= 0) return 'Top the ' + name + ' position up by $' + half + ' after the first week, from the same wallet.';
    if (c.indexOf('chain') >= 0) return 'Use $' + half + " in a second native app on " + name + "'s chain, from the same wallet.";
    if (c.indexOf('payment') >= 0) return 'Make a second payment of $' + half + ' through ' + name + ' to a different address you control.';
    if (c.indexOf('governance') >= 0) return 'Vote on a second proposal through ' + name + ' and keep the voting receipt.';
    return 'Make a second $' + half + ' deposit into ' + name + ' on ' + chain + ' from the same wallet a week later.';
  }
  function weeklyFor(p) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Once a week, add a small top-up or pay a little interest on the ' + name + ' position.';
    if (c.indexOf('dex') >= 0 || c.indexOf('liquidity manager') >= 0) return 'Once a week, swap a small amount through ' + name + " and check the pool's range.";
    if (c.indexOf('yield') >= 0 || c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Once a week, claim any rewards the ' + name + ' vault shows and redeposit them.';
    if (c.indexOf('bridge') >= 0 || c.indexOf('cross chain') >= 0) return 'Once a week, bridge a small amount through ' + name + ' and use it on the other side.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'Once a week, check the staking rewards ' + name + ' shows and keep them staked.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Once a week, rebalance the hedge on ' + name + ' back to its target size.';
    if (c.indexOf('prediction') >= 0) return 'Once a week, settle one market on ' + name + ' and open a fresh one.';
    if (c.indexOf('rwa') >= 0) return 'Once a week, check the yield ' + name + ' reports and leave it compounding.';
    if (c.indexOf('stable') >= 0) return 'Once a week, move a small amount of the stable asset through ' + name + '.';
    if (c.indexOf('insurance') >= 0) return 'Once a week, check the ' + name + ' policy still covers the assets it names.';
    if (c.indexOf('basis') >= 0) return 'Once a week, check the funding ' + name + ' reports and leave the position alone.';
    if (c.indexOf('chain') >= 0) return 'Once a week, use one native app on ' + name + "'s chain from the farm wallet.";
    if (c.indexOf('payment') >= 0) return 'Once a week, send a small payment through ' + name + ' and keep the receipt.';
    if (c.indexOf('governance') >= 0) return 'Once a week, read the live proposals on ' + name + ' and vote on one.';
    return 'Once a week, make one small qualifying action on ' + name + ', such as a deposit, a swap or a vote.';
  }
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  function farmSteps(p) {
    var chain = chainOf(p);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    var gas = gasFor(chain);
    var half = Math.max(25, Math.round(capital / 2));
    return [
      { text: 'Set up a fresh wallet that holds only the funds you plan to farm on ' + chain + ', and keep its seed phrase offline on paper.', cost: gas + ' for the first transaction', time: '10 minutes' },
      { text: actionFor(p, capital, chain), cost: '$' + capital + ' of capital and ' + gas, time: '15 minutes to set up' },
      { text: boostFor(p, capital, chain), cost: '$' + half + ' of capital and ' + gas, time: '15 minutes' },
      { text: weeklyFor(p), cost: gas + ' a week', time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + capital + ' stays in the position', time: hold + ' days' },
      { text: "Before you withdraw, open " + p.name + "'s own points or rewards page from the link the protocol itself publishes and claim only there.", cost: 'no fee to check, and never pay anyone to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction hash in a farm log, then unwind in reverse order: close the second position first, then the first, and check the wallet is empty before you stop.', cost: gas + ' to unwind', time: '10 minutes' }
    ].map(stepText);
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('watch') === '1') state.watchOnly = true;
    if (params.get('sort')) state.sort = params.get('sort');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.watchOnly) params.set('watch', '1');
    if (state.sort !== 'implied') params.set('sort', state.sort);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.watchOnly && !r.watchlist) return false;
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (state.chain !== 'all' && !(r.chains || []).includes(state.chain)) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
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
      else if (key === 'rank') { av = a.rank; bv = b.rank; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function fillStatic() {
    document.getElementById('meta-asof').textContent = 'Snapshot ' + DATA.as_of;
    document.getElementById('meta-model').textContent = DATA.model_version + ' model';
    document.getElementById('foot-asof').textContent = DATA.as_of;
    document.getElementById('headline').textContent = DATA.watchlist_size + ' watchlist protocols, ranked by implied value';
    document.getElementById('stat-watch').textContent = DATA.watchlist_size + ' / ' + DATA.watchlist_size;
    document.getElementById('stat-rows').textContent = String(DATA.board_size);
    document.getElementById('stat-early').textContent = String(DATA.early_size);
    document.getElementById('stat-live').textContent = String(DATA.live_size);
    var m = DATA.model;
    document.getElementById('global-median').textContent = fmtRatio(DATA.global_median);
    document.getElementById('formula').textContent =
      'implied value = TVL x category multiple x (1 + clamp(7d change, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100 x ' + m.growth_weight + ') x (' + m.age_floor + ' + min(age, ' + m.age_days + ') / ' + m.age_days + ' x ' + (m.age_ceiling - m.age_floor).toFixed(2) + ')';
    var top = DATA.rows.slice(0, 10);
    var max = top.length ? top[0].implied_value_usd : 1;
    var ol = document.getElementById('top10');
    ol.textContent = '';
    top.forEach(function (r) {
      var li = el('li', null,
        el('span', { class: 'bar-rank', text: String(r.rank) }),
        el('span', { class: 'bar-name', text: r.name }),
        el('span', { class: 'bar-track' }, el('i', { class: 'bar-fill', style: 'width:' + Math.max(2, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
        el('span', { class: 'bar-value', text: fmtUsd(r.implied_value_usd) })
      );
      li.style.cursor = 'pointer';
      li.addEventListener('click', function () { openDetail(r.slug); });
      ol.appendChild(li);
    });
    var comps = document.getElementById('comps-body');
    comps.textContent = '';
    DATA.comps.forEach(function (c) {
      comps.appendChild(el('tr', null,
        el('td', { text: c.category }),
        el('td', { text: String(c.live_count) }),
        el('td', { text: c.median_ratio === null ? 'n/a' : fmtRatio(c.median_ratio) }),
        el('td', { text: fmtRatio(c.multiple) })
      ));
    });
    var live = document.getElementById('live-body');
    live.textContent = '';
    DATA.live.forEach(function (r) {
      live.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: fmtRatio(r.mcap_tvl) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) })
      ));
    });
    var cats = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var catSel = document.getElementById('category');
    cats.forEach(function (c) { catSel.appendChild(el('option', { value: c, text: c })); });
    var chains = Array.from(new Set(DATA.rows.reduce(function (acc, r) { return acc.concat(r.chains || []); }, []))).sort();
    var chainSel = document.getElementById('chain');
    chains.forEach(function (c) { chainSel.appendChild(el('option', { value: c, text: c })); });
  }

  function renderBoard() {
    var list = sortedRows(filteredRows());
    var tbody = document.getElementById('board-body');
    tbody.textContent = '';
    document.getElementById('board-empty').hidden = list.length !== 0;
    document.getElementById('count').textContent = list.length + ' of ' + DATA.board_size + ' rows shown';
    var max = list.length ? Math.max.apply(null, list.map(function (r) { return r.implied_value_usd; })) : 1;
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', null, el('span', { class: r.watchlist ? 'tag watch' : 'tag early', text: r.watchlist ? 'WATCHLIST' : 'EARLY' }))
      );
      tbody.appendChild(tr);
    });
  }

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    var panel = document.getElementById('detail');
    panel.hidden = false;
    document.getElementById('detail-kicker').textContent = 'Rank ' + row.rank + ' of ' + DATA.board_size + (row.watchlist ? ' · watchlist' : ' · early radar');
    document.getElementById('detail-title').textContent = row.name;
    document.getElementById('detail-sub').textContent = (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') + ' · records no token';
    var eq = document.getElementById('detail-equation');
    eq.textContent = '';
    var recomputed = impliedOf(row);
    var rows = [
      ['TVL', fmtUsd(row.tvl_usd)],
      ['Category multiple (' + (row.category || 'no category') + ')', fmtRatio(row.category_multiple)],
      ['7-day growth', fmtPct(row.change_7d)],
      ['Growth multiplier', Number(row.growth_multiplier).toFixed(4)],
      ['Age with no token', fmtAge(row.age_days)],
      ['Age multiplier', Number(row.age_multiplier).toFixed(4)]
    ];
    rows.forEach(function (pair) {
      eq.appendChild(el('div', null, el('dt', { text: pair[0] }), el('dd', { text: pair[1] })));
    });
    eq.appendChild(el('div', { class: 'total' }, el('dt', { text: 'Implied value' }), el('dd', { text: fmtUsd(row.implied_value_usd) })));
    document.getElementById('detail-check').textContent =
      'The page recomputes this row as ' + fmtUsd(recomputed) +
      (recomputed === row.implied_value_usd ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.');
    var steps = document.getElementById('detail-steps');
    steps.textContent = '';
    farmSteps(row).forEach(function (s) {
      var at = s.indexOf(' Cost: ');
      var action = at >= 0 ? s.slice(0, at) : s;
      var tail = at >= 0 ? s.slice(at + 1) : '';
      steps.appendChild(el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail })));
    });
    panel.scrollIntoView({ block: 'nearest' });
    renderBoard();
  }

  function closeDetail() {
    state.selected = null;
    document.getElementById('detail').hidden = true;
    writeHash();
    renderBoard();
  }

  function bind() {
    var q = document.getElementById('q');
    q.value = state.q;
    q.addEventListener('input', function () { state.q = q.value; writeHash(); renderBoard(); });
    var cat = document.getElementById('category');
    cat.value = state.category;
    cat.addEventListener('change', function () { state.category = cat.value; writeHash(); renderBoard(); });
    var chain = document.getElementById('chain');
    chain.value = state.chain;
    chain.addEventListener('change', function () { state.chain = chain.value; writeHash(); renderBoard(); });
    var watch = document.getElementById('watch-only');
    watch.checked = state.watchOnly;
    watch.addEventListener('change', function () { state.watchOnly = watch.checked; writeHash(); renderBoard(); });
    var sort = document.getElementById('sort');
    sort.value = state.sort;
    sort.addEventListener('change', function () { state.sort = sort.value; state.dir = -1; writeHash(); renderBoard(); });
    document.querySelectorAll('th button[data-sort]').forEach(function (b) {
      b.addEventListener('click', function () {
        var key = b.getAttribute('data-sort');
        if (state.sort === key) state.dir = -state.dir;
        else { state.sort = key; state.dir = key === 'name' ? 1 : -1; }
        sort.value = state.sort;
        writeHash();
        renderBoard();
      });
    });
    document.getElementById('detail-close').addEventListener('click', closeDetail);
    document.getElementById('clear-filters').addEventListener('click', function () {
      state.q = ''; state.category = 'all'; state.chain = 'all'; state.watchOnly = false;
      q.value = ''; cat.value = 'all'; chain.value = 'all'; watch.checked = false;
      writeHash();
      renderBoard();
    });
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && state.selected) closeDetail();
    });
  }

  readHash();
  fillStatic();
  bind();
  renderBoard();
  if (state.selected) openDetail(state.selected);
})();
