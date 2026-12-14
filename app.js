(function () {
  'use strict';
  var Core = window.SpecGuardCore;
  var $ = function (id) { return document.getElementById(id); };
  var state = { filter: 'all', query: '', last: null, timer: 0 };
  var SEV_LABEL = { breaking: 'BREAKING', warning: 'WARNING', 'non-breaking': 'NON-BREAKING' };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function plural(n, word) {
    return n + ' ' + word;
  }

  function renderErrors(errors) {
    var box = $('errors');
    clear(box);
    errors.forEach(function (e) {
      box.appendChild(el('p', '', (e.side === 'base' ? 'Base spec' : 'Head spec') + ', line ' + e.line + ': ' + e.message));
    });
    box.hidden = errors.length === 0;
  }

  function matches(change) {
    if (state.filter !== 'all' && change.severity !== state.filter) return false;
    var q = state.query.trim().toLowerCase();
    if (!q) return true;
    var hay = [change.path, change.method, change.code, change.location, change.message].join(' ').toLowerCase();
    return hay.indexOf(q) !== -1;
  }

  function renderChanges() {
    var list = $('change-list');
    var empty = $('change-empty');
    clear(list);
    var res = state.last && state.last.result;
    if (!res) {
      empty.hidden = true;
      return;
    }
    var shown = res.changes.filter(matches);
    shown.forEach(function (c) {
      var li = el('li', 'change');
      li.setAttribute('data-severity', c.severity);
      var head = el('div', 'head');
      head.appendChild(el('span', 'sev sev-' + c.severity, SEV_LABEL[c.severity] || c.severity.toUpperCase()));
      head.appendChild(el('span', 'where', (c.method ? c.method + ' ' : '') + c.path));
      head.appendChild(el('span', 'loc', c.location));
      head.appendChild(el('span', 'rule', c.code + (c.line > 1 ? ' - head line ' + c.line : '')));
      li.appendChild(head);
      li.appendChild(el('p', 'msg', c.message));
      list.appendChild(li);
    });
    if (shown.length === 0) {
      empty.textContent = res.changes.length === 0 ? 'No differences found between the two specs.' : 'No changes match this filter.';
      empty.hidden = false;
    } else {
      empty.hidden = true;
    }
  }

  function run() {
    var out = Core.compareSpecs($('base-input').value, $('head-input').value);
    state.last = out;
    renderErrors(out.errors);
    var s = out.result ? out.result.summary : { breaking: 0, warning: 0, nonBreaking: 0, total: 0 };
    $('count-breaking').textContent = plural(s.breaking, 'Breaking');
    $('count-nonbreaking').textContent = plural(s.nonBreaking, 'Non-Breaking');
    $('count-warning').textContent = plural(s.warning, 'Warnings');
    var verdict = '';
    if (!out.ok) verdict = 'Fix the spec errors above to see the diff.';
    else if (s.breaking > 0) verdict = 'Breaking: ' + plural(s.breaking, s.breaking === 1 ? 'change' : 'changes') + ' can break existing clients. Do not ship as a compatible release.';
    else verdict = 'No breaking changes found.';
    $('verdict').textContent = verdict;
    $('md-preview').textContent = out.markdown;
    $('btn-copy-md').disabled = !out.ok;
    $('btn-download-md').disabled = !out.ok;
    $('export-status').textContent = '';
    renderChanges();
  }

  function schedule() {
    clearTimeout(state.timer);
    state.timer = setTimeout(run, 120);
  }

  function setPreset(key) {
    var p = Core.PRESETS[key];
    if (!p) return;
    $('base-input').value = p.base;
    $('head-input').value = p.head;
    clearTimeout(state.timer);
    run();
  }

  function setFilter(value) {
    state.filter = value;
    Array.prototype.forEach.call(document.querySelectorAll('[data-filter]'), function (b) {
      var on = b.getAttribute('data-filter') === value;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    renderChanges();
  }

  function status(msg) {
    $('export-status').textContent = msg;
  }

  function copyMarkdown() {
    var text = state.last ? state.last.markdown : '';
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { status('Markdown copied to clipboard.'); },
        function () { status('Copy was blocked by the browser; use Download .md instead.'); }
      );
    } else {
      status('Copy was blocked by the browser; use Download .md instead.');
    }
  }

  function downloadMarkdown() {
    var text = state.last ? state.last.markdown : '';
    if (!text) return;
    var url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    var a = document.createElement('a');
    a.href = url;
    a.download = 'specguard-changelog.md';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    status('Downloaded specguard-changelog.md');
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-preset]'), function (b) {
    b.addEventListener('click', function () { setPreset(b.getAttribute('data-preset')); });
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-filter]'), function (b) {
    b.addEventListener('click', function () { setFilter(b.getAttribute('data-filter')); });
  });
  $('base-input').addEventListener('input', schedule);
  $('head-input').addEventListener('input', schedule);
  $('filter-text').addEventListener('input', function (e) { state.query = e.target.value; renderChanges(); });
  $('btn-copy-md').addEventListener('click', copyMarkdown);
  $('btn-download-md').addEventListener('click', downloadMarkdown);

  setPreset('breaking');
}());
