/**
 * pageAgent runs INSIDE the target web page via:
 *   chrome.scripting.executeScript({ target: { tabId }, func: pageAgent, args: [action, args] })
 *
 * IMPORTANT: This function must be completely self-contained. It is serialized and
 * injected into the page, so it cannot reference anything from module scope.
 */
export function pageAgent(action, args = {}) {
  const MAX_ELEMENTS = 250;
  const MAX_TEXT = 4000;
  const MAX_LABEL = 80;

  const norm = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const truncate = (value, max) => {
    const s = String(value == null ? '' : value);
    return s.length > max ? s.slice(0, Math.max(0, max - 1)) + '…' : s;
  };
  const cssEscape = (value) => {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(String(value));
    return String(value).replace(/"/g, '\\"');
  };
  // Walk the document plus every open shadow root.
  const walkRoots = (root, visit) => {
    visit(root);
    let all = [];
    try {
      all = root.querySelectorAll('*');
    } catch (_) {
      all = [];
    }
    for (const node of all) {
      if (node.hasAttribute && node.hasAttribute('data-ba-overlay')) continue;
      if (node.shadowRoot) walkRoots(node.shadowRoot, visit);
    }
  };
  const getById = (id) => {
    const raw = String(id == null ? '' : id).replace(/^\[|\]$/g, '').trim();
    if (!/^\d+$/.test(raw)) return null;
    const selector = '[data-agent-id="' + cssEscape(raw) + '"]';
    let found = null;
    walkRoots(document, (root) => {
      if (found) return;
      try {
        found = root.querySelector(selector);
      } catch (_) {}
    });
    return found;
  };
  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(el);
    if (!style) return false;
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (Number(style.opacity) === 0) return false;
    return true;
  };
  const labelFor = (el) => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const aria = el.getAttribute('aria-label');
    if (aria) return aria;
    if (el.labels && el.labels.length) {
      const text = norm(
        Array.from(el.labels)
          .map((l) => {
            try {
              const clone = l.cloneNode(true);
              clone.querySelectorAll('select, input, textarea, button').forEach((n) => n.remove());
              return clone.textContent || '';
            } catch (_) {
              return l.textContent || '';
            }
          })
          .join(' ')
      );
      if (text) return text;
    }
    if (tag === 'input' && ['submit', 'button', 'reset'].includes(type)) return el.value || '';
    if (el.getAttribute('placeholder')) return el.getAttribute('placeholder');
    if (el.getAttribute('title')) return el.getAttribute('title');
    const text = norm(el.innerText || el.textContent || '');
    if (text) return text;
    const img = el.querySelector ? el.querySelector('img[alt]') : null;
    if (img && img.getAttribute('alt')) return img.getAttribute('alt');
    if (el.getAttribute('alt')) return el.getAttribute('alt');
    if (el.getAttribute('name')) return el.getAttribute('name');
    return '';
  };
  const describe = (el, id) => {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    const type = (el.getAttribute('type') || '').toLowerCase();
    const parts = ['[' + id + '] ' + tag + (tag === 'input' && type ? '[type=' + type + ']' : '')];
    if (role) parts.push('role=' + role);
    const label = truncate(norm(labelFor(el)), MAX_LABEL).replace(/"/g, "'");
    if (label) parts.push('"' + label + '"');
    if (el.name) parts.push('name=' + el.name);
    const placeholder = el.getAttribute('placeholder');
    if (placeholder && norm(placeholder) !== label) {
      parts.push('placeholder="' + truncate(norm(placeholder), 50).replace(/"/g, "'") + '"');
    }
    if (tag === 'a') {
      const href = el.getAttribute('href');
      if (href && !/^javascript:/i.test(href)) parts.push('href=' + truncate(href, 70));
    }
    if (type === 'checkbox' || type === 'radio') parts.push(el.checked ? '(checked)' : '(unchecked)');
    if (tag === 'select') {
      const opt = el.options[el.selectedIndex];
      parts.push('selected="' + truncate(norm(opt ? opt.text : ''), 40).replace(/"/g, "'") + '"');
    }
    if (tag === 'input' && type === 'password') {
      if (el.value) parts.push('value="••••••"');
    } else if ((tag === 'input' || tag === 'textarea') && !['checkbox', 'radio', 'submit', 'button', 'reset', 'file'].includes(type)) {
      if (el.value) parts.push('value="' + truncate(norm(el.value), 60).replace(/"/g, "'") + '"');
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') parts.push('(disabled)');
    if (el.getAttribute('aria-expanded') === 'true') parts.push('(expanded)');
    if (el.getAttribute('aria-checked') === 'true') parts.push('(checked)');
    return parts.join(' ');
  };

  const INTERACTIVE_SELECTOR = [
    'a[href]',
    'button',
    'input',
    'select',
    'textarea',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="combobox"]',
    '[onclick]',
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');

  const snapshot = () => {
    // Clear previous ids so stale ids can never resolve to the wrong element.
    walkRoots(document, (root) => {
      try {
        root.querySelectorAll('[data-agent-id]').forEach((el) => el.removeAttribute('data-agent-id'));
      } catch (_) {}
    });

    const elements = [];
    const seen = new Set();
    const nodes = [];
    walkRoots(document, (root) => {
      let found = [];
      try {
        found = root.querySelectorAll(INTERACTIVE_SELECTOR);
      } catch (_) {
        found = [];
      }
      for (const el of found) {
        if (seen.has(el)) continue;
        seen.add(el);
        nodes.push(el);
      }
    });

    for (const el of nodes) {
      if (elements.length >= MAX_ELEMENTS) break;
      if (!isVisible(el)) continue;

      // Skip generic containers nested inside a real interactive element
      // (e.g. a div[tabindex] inside a button) to keep the snapshot clean.
      const tag = el.tagName.toLowerCase();
      const isNativeControl = ['a', 'button', 'input', 'select', 'textarea', 'summary'].includes(tag);
      if (!isNativeControl && el.parentElement && el.parentElement.closest('button, a[href]')) continue;

      // Skip the wrapper element of an anchor/button if it has no own action.
      if (!isNativeControl && el.querySelector('a[href], button, input, select, textarea')) continue;

      const id = elements.length + 1;
      el.setAttribute('data-agent-id', String(id));
      elements.push(describe(el, id));
    }

    let text = '';
    try {
      text = truncate(norm(document.body ? document.body.innerText : ''), MAX_TEXT);
    } catch (_) {
      text = '';
    }

    return {
      ok: true,
      url: location.href,
      title: document.title || '',
      scrollY: Math.round(window.scrollY || 0),
      viewportHeight: window.innerHeight,
      docHeight: Math.max(
        document.documentElement ? document.documentElement.scrollHeight : 0,
        document.body ? document.body.scrollHeight : 0
      ),
      elements,
      iframes: document.querySelectorAll('iframe').length,
      text,
    };
  };

  const fireMouseSequence = (el) => {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
    };
    const fire = (Ctor, type, extra) => {
      try {
        el.dispatchEvent(new Ctor(type, Object.assign({}, base, extra || {})));
      } catch (_) {
        /* ignore unsupported event constructors */
      }
    };
    fire(PointerEvent, 'pointerover');
    fire(MouseEvent, 'mouseover');
    fire(PointerEvent, 'pointerenter', { bubbles: false });
    fire(MouseEvent, 'mouseenter', { bubbles: false });
    fire(PointerEvent, 'pointermove');
    fire(MouseEvent, 'mousemove');
    fire(PointerEvent, 'pointerdown');
    fire(MouseEvent, 'mousedown');
    try {
      if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    } catch (_) {}
    fire(PointerEvent, 'pointerup', { buttons: 0 });
    fire(MouseEvent, 'mouseup', { buttons: 0 });
    if (typeof el.click === 'function') el.click();
    else fire(MouseEvent, 'click', { buttons: 0, detail: 1 });
  };

  const pressEnter = (target) => {
    const keyCode = 13;
    for (const type of ['keydown', 'keypress', 'keyup']) {
      const ev = new KeyboardEvent(type, {
        key: 'Enter',
        code: 'Enter',
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      try {
        Object.defineProperty(ev, 'keyCode', { get: () => keyCode });
        Object.defineProperty(ev, 'which', { get: () => keyCode });
      } catch (_) {}
      target.dispatchEvent(ev);
    }
  };

  // ---------- Visual cursor / action overlay ----------
  // Purely cosmetic, lives in a shadow root on a host marked data-ba-overlay,
  // which walkRoots skips so it never pollutes snapshots. Never throws into actions.
  const OVERLAY_ATTR = 'data-ba-overlay';

  // Host sits in the page DOM, so force its styles with !important.
  const forceStyles = (el, styles) => {
    for (const key of Object.keys(styles)) {
      try {
        el.style.setProperty(key, styles[key], 'important');
      } catch (_) {
        try {
          el.style[key] = styles[key];
        } catch (_2) {}
      }
    }
  };

  // Elements inside the shadow root are already isolated from page CSS.
  // Do NOT use !important on animated properties: !important would override
  // Web Animations keyframes and keep them stuck at their base values.
  const setStyles = (el, styles) => {
    for (const key of Object.keys(styles)) {
      try {
        el.style.setProperty(key, styles[key]);
      } catch (_) {
        try {
          el.style[key] = styles[key];
        } catch (_2) {}
      }
    }
  };

  const ensureOverlay = () => {
    let host = document.querySelector('[' + OVERLAY_ATTR + ']');
    if (host && !host.shadowRoot) host = null;
    if (!host) {
      host = document.createElement('div');
      host.setAttribute(OVERLAY_ATTR, '1');
      host.setAttribute('aria-hidden', 'true');
      forceStyles(host, {
        position: 'fixed',
        left: '0',
        top: '0',
        width: '0',
        height: '0',
        overflow: 'visible',
        'z-index': '2147483647',
        'pointer-events': 'none',
        border: 'none',
        padding: '0',
        margin: '0',
        background: 'transparent',
        display: 'block',
        transform: 'none',
        filter: 'none',
        opacity: '1',
        visibility: 'visible',
      });
      host.attachShadow({ mode: 'open' });
      (document.documentElement || document.body).appendChild(host);
    }
    return { host, shadow: host.shadowRoot };
  };

  const hideOverlay = () => {
    try {
      const host = document.querySelector('[' + OVERLAY_ATTR + ']');
      if (host && host.shadowRoot) {
        host.dataset.baSeq = String(Number(host.dataset.baSeq || '0') + 1);
        host.shadowRoot.textContent = '';
      }
    } catch (_) {}
  };

  const nextOverlay = () => {
    const { host, shadow } = ensureOverlay();
    const seq = Number(host.dataset.baSeq || '0') + 1;
    host.dataset.baSeq = String(seq);
    shadow.textContent = '';
    return { host, shadow, seq };
  };

  const runAnim = (el, keyframes, options) => {
    try {
      return el.animate(keyframes, options);
    } catch (_) {
      return null;
    }
  };

  const makeCursorEl = (doc) => {
    const NS = 'http://www.w3.org/2000/svg';
    const wrap = doc.createElement('div');
    setStyles(wrap, {
      position: 'fixed',
      left: '0',
      top: '0',
      width: '24px',
      height: '24px',
      'pointer-events': 'none',
      'z-index': '2147483647',
      'transform-origin': '4px 2px',
      'will-change': 'transform',
    });
    const svg = doc.createElementNS(NS, 'svg');
    svg.setAttribute('width', '24');
    svg.setAttribute('height', '24');
    svg.setAttribute('viewBox', '0 0 24 24');
    setStyles(svg, { display: 'block', overflow: 'visible', filter: 'drop-shadow(0 2px 4px rgba(0, 0, 0, .35))' });
    const path = doc.createElementNS(NS, 'path');
    path.setAttribute('d', 'M4 2 L4 20 L9.2 15.3 L12.5 22 L15.3 20.6 L12 14 L19 13.6 Z');
    path.setAttribute('fill', '#ffffff');
    path.setAttribute('stroke', '#1f1e1c');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    wrap.appendChild(svg);
    return wrap;
  };

  const makeLabel = (doc, text, x, y, accent) => {
    const pill = doc.createElement('div');
    pill.textContent = text;
    setStyles(pill, {
      position: 'fixed',
      left: Math.round(Math.min(Math.max(8, x + 16), Math.max(8, window.innerWidth - 230))) + 'px',
      top: Math.round(Math.min(Math.max(8, y + 18), Math.max(8, window.innerHeight - 40))) + 'px',
      'max-width': '220px',
      'white-space': 'nowrap',
      overflow: 'hidden',
      'text-overflow': 'ellipsis',
      padding: '4px 9px',
      'border-radius': '999px',
      background: accent ? '#d97757' : '#1f1e1c',
      color: '#ffffff',
      font: '550 12px/1.35 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      'letter-spacing': '0.01em',
      'box-shadow': '0 4px 14px rgba(0, 0, 0, .22)',
      'pointer-events': 'none',
      'z-index': '2147483647',
      opacity: '0',
    });
    return pill;
  };

  const makeHighlight = (doc, rect, pad) => {
    const p = pad == null ? 4 : pad;
    const left = Math.max(0, rect.left - p);
    const top = Math.max(0, rect.top - p);
    const right = Math.min(window.innerWidth, rect.right + p);
    const bottom = Math.min(window.innerHeight, rect.bottom + p);
    const box = doc.createElement('div');
    setStyles(box, {
      position: 'fixed',
      left: Math.round(left) + 'px',
      top: Math.round(top) + 'px',
      width: Math.max(0, Math.round(right - left)) + 'px',
      height: Math.max(0, Math.round(bottom - top)) + 'px',
      border: '2px solid #d97757',
      'border-radius': '9px',
      background: 'rgba(217, 119, 87, 0.10)',
      'box-shadow': '0 0 0 3px rgba(217, 119, 87, 0.16)',
      'box-sizing': 'border-box',
      'pointer-events': 'none',
      opacity: '0',
    });
    return box;
  };

  const showActionFx = (opts) => {
    try {
      const { host, shadow, seq } = nextOverlay();
      const doc = document;
      const x = Number.isFinite(opts.x) ? opts.x : Math.round(window.innerWidth / 2);
      const y = Number.isFinite(opts.y) ? opts.y : Math.round(window.innerHeight / 2);
      const prevX = Number(host.dataset.baX);
      const prevY = Number(host.dataset.baY);
      const hasPrev = host.dataset.baX != null && host.dataset.baY != null && Number.isFinite(prevX) && Number.isFinite(prevY);
      const startX = hasPrev ? prevX : Math.round(window.innerWidth / 2);
      const startY = hasPrev ? prevY : Math.round(window.innerHeight / 2);
      host.dataset.baX = String(Math.round(x));
      host.dataset.baY = String(Math.round(y));

      const cursor = makeCursorEl(doc);
      const fromT = 'translate(' + (startX - 4) + 'px, ' + (startY - 2) + 'px)';
      const toT = 'translate(' + (x - 4) + 'px, ' + (y - 2) + 'px)';
      setStyles(cursor, { transform: fromT, opacity: '0' });
      shadow.appendChild(cursor);
      runAnim(cursor, [{ opacity: 0 }, { opacity: 1 }], { duration: 120, fill: 'forwards' });
      runAnim(cursor, [{ transform: fromT }, { transform: toT }], {
        duration: 300,
        easing: 'cubic-bezier(.22, .8, .24, 1)',
        fill: 'forwards',
      });

      const rect = opts.rect;
      if (
        rect &&
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.top < window.innerHeight &&
        rect.right > 0 &&
        rect.left < window.innerWidth
      ) {
        const box = makeHighlight(doc, rect, 4);
        shadow.appendChild(box);
        runAnim(
          box,
          [
            { opacity: 0, transform: 'scale(0.97)' },
            { opacity: 1, transform: 'scale(1)', offset: 0.18 },
            { opacity: 1, transform: 'scale(1)', offset: 0.72 },
            { opacity: 0, transform: 'scale(1.015)' },
          ],
          { duration: 1400, easing: 'ease-out', fill: 'forwards', delay: 260 }
        );
      }

      if (opts.label) {
        const label = makeLabel(doc, opts.label, x, y, !!opts.accent);
        setStyles(label, { transform: 'translateY(4px)' });
        shadow.appendChild(label);
        runAnim(
          label,
          [
            { opacity: 0, transform: 'translateY(4px)' },
            { opacity: 1, transform: 'translateY(0)', offset: 0.15 },
            { opacity: 1, transform: 'translateY(0)', offset: 0.75 },
            { opacity: 0, transform: 'translateY(-4px)' },
          ],
          { duration: 1500, easing: 'ease-out', fill: 'forwards', delay: 250 }
        );
      }

      if (opts.ripple !== false) {
        const ripple = doc.createElement('div');
        setStyles(ripple, {
          position: 'fixed',
          left: x - 8 + 'px',
          top: y - 8 + 'px',
          width: '16px',
          height: '16px',
          'border-radius': '50%',
          border: '2px solid #d97757',
          background: 'rgba(217, 119, 87, 0.22)',
          'box-sizing': 'border-box',
          'pointer-events': 'none',
          opacity: '0',
        });
        shadow.appendChild(ripple);
        runAnim(
          ripple,
          [
            { opacity: 0, transform: 'scale(0.4)' },
            { opacity: 0.95, transform: 'scale(1)', offset: 0.15 },
            { opacity: 0, transform: 'scale(3.2)' },
          ],
          { duration: 620, easing: 'ease-out', fill: 'forwards', delay: 280 }
        );
      }

      if (opts.press !== false) {
        runAnim(
          cursor,
          [
            { transform: toT + ' scale(1)' },
            { transform: toT + ' scale(0.82)', offset: 0.5 },
            { transform: toT + ' scale(1)' },
          ],
          { duration: 260, easing: 'ease-out', fill: 'forwards', delay: 300 }
        );
      }

      setTimeout(() => {
        try {
          if (host.isConnected && host.dataset.baSeq === String(seq) && host.shadowRoot) {
            host.shadowRoot.textContent = '';
          }
        } catch (_) {}
      }, 1780);
    } catch (_) {
      /* the overlay must never break the action */
    }
  };

  const showToast = (text) => {
    try {
      const { host, shadow, seq } = nextOverlay();
      const pill = document.createElement('div');
      pill.textContent = String(text == null ? '' : text);
      setStyles(pill, {
        position: 'fixed',
        left: '50%',
        top: '50%',
        padding: '8px 16px',
        'border-radius': '999px',
        background: '#1f1e1c',
        color: '#ffffff',
        font: '600 13px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
        'box-shadow': '0 8px 24px rgba(0, 0, 0, .25)',
        'pointer-events': 'none',
        'white-space': 'nowrap',
        opacity: '0',
        'z-index': '2147483647',
        transform: 'translate(-50%, -50%)',
      });
      shadow.appendChild(pill);
      runAnim(
        pill,
        [
          { opacity: 0, transform: 'translate(-50%, -50%) scale(.94)' },
          { opacity: 1, transform: 'translate(-50%, -50%) scale(1)', offset: 0.15 },
          { opacity: 1, transform: 'translate(-50%, -50%) scale(1)', offset: 0.7 },
          { opacity: 0, transform: 'translate(-50%, -50%) scale(1)' },
        ],
        { duration: 1300, easing: 'ease-out', fill: 'forwards' }
      );
      setTimeout(() => {
        try {
          if (host.isConnected && host.dataset.baSeq === String(seq) && host.shadowRoot) {
            host.shadowRoot.textContent = '';
          }
        } catch (_) {}
      }, 1450);
    } catch (_) {}
  };

  const centerOfEl = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      return {
        rect,
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
      };
    } catch (_) {
      return { rect: null, x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) };
    }
  };

  const click = (a) => {
    const el = getById(a.id);
    if (!el) {
      return { ok: false, error: 'Element id ' + a.id + ' was not found. Take a fresh snapshot and use a current id.' };
    }
    const description = describe(el, a.id);
    let openedInSameTab = false;
    if (el.tagName === 'A' && el.getAttribute('target') === '_blank' && el.getAttribute('href')) {
      // The agent controls a single tab, so open target=_blank links in this tab.
      el.removeAttribute('target');
      openedInSameTab = true;
    }
    try {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    } catch (_) {
      try {
        el.scrollIntoView();
      } catch (_2) {}
    }
    const pos = centerOfEl(el);
    const shortLabel = truncate(norm(labelFor(el)), 26);
    showActionFx({
      x: pos.x,
      y: pos.y,
      rect: pos.rect,
      label: 'click' + (shortLabel ? ' "' + shortLabel + '"' : ''),
    });
    fireMouseSequence(el);
    return { ok: true, message: 'Clicked ' + description + (openedInSameTab ? ' (opened in the same tab)' : '') };
  };

  const typeText = (a) => {
    const el = getById(a.id);
    if (!el) {
      return { ok: false, error: 'Element id ' + a.id + ' was not found. Take a fresh snapshot and use a current id.' };
    }
    const text = String(a.text == null ? '' : a.text);
    const clear = a.clear !== false;
    const submit = a.submit === true;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    const description = describe(el, a.id);

    try {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    } catch (_) {}
    try {
      if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    } catch (_) {}

    const typePos = centerOfEl(el);
    const shortText = truncate(norm(text), 24);
    const typeLabel =
      tag === 'select'
        ? 'select "' + shortText + '"'
        : (text ? 'type "' + shortText + '"' : 'clear field') + (submit ? ' ↵' : '');
    showActionFx({ x: typePos.x, y: typePos.y, rect: typePos.rect, label: typeLabel });

    if (tag === 'select') {
      const target = norm(text).toLowerCase();
      const options = Array.from(el.options || []);
      let opt =
        options.find((o) => String(o.value).toLowerCase() === target) ||
        options.find((o) => norm(o.text).toLowerCase() === target) ||
        options.find((o) => norm(o.text).toLowerCase().includes(target));
      if (!opt) {
        return {
          ok: false,
          error: 'Option ' + JSON.stringify(text) + ' not found. Available options: ' + options.map((o) => norm(o.text)).join(', '),
        };
      }
      el.value = opt.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, message: 'Selected ' + JSON.stringify(norm(opt.text)) + ' in ' + description };
    }

    if (tag === 'input' || tag === 'textarea') {
      if (['checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image', 'hidden'].includes(type)) {
        return {
          ok: false,
          error: 'Element ' + description + ' is an input[type=' + type + ']; use click for it instead of type_text.',
        };
      }
      const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      const nextValue = clear ? text : String(el.value || '') + text;
      try {
        if (descriptor && descriptor.set) descriptor.set.call(el, nextValue);
        else el.value = nextValue;
      } catch (_) {
        el.value = nextValue;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      try {
        if (typeof el.setSelectionRange === 'function') el.setSelectionRange(el.value.length, el.value.length);
      } catch (_) {}
      return { ok: true, message: 'Typed ' + JSON.stringify(text) + ' into ' + description };
    }

    if (
      el.isContentEditable ||
      el.getAttribute('contenteditable') === 'true' ||
      el.getAttribute('contenteditable') === ''
    ) {
      try {
        const range = document.createRange();
        range.selectNodeContents(el);
        if (!clear) range.collapse(false);
        const selection = window.getSelection();
        if (selection) {
          selection.removeAllRanges();
          selection.addRange(range);
        }
      } catch (_) {}
      let inserted = false;
      try {
        inserted = document.execCommand('insertText', false, text);
      } catch (_) {
        inserted = false;
      }
      if (!inserted) {
        el.textContent = clear ? text : String(el.textContent || '') + text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      }
      return { ok: true, message: 'Typed ' + JSON.stringify(text) + ' into ' + description };
    }

    return { ok: false, error: 'Element ' + description + ' is not a text field, select or editable area.' };
  };

  const submitForm = (el) => {
    let submitted = false;
    if (el.form && typeof el.form.requestSubmit === 'function') {
      try {
        // Pass the first usable submit button as the submitter so its name/value
        // and formaction are honored, just like pressing Enter in a real browser.
        let submitter = null;
        try {
          const buttons = Array.from(
            el.form.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type])')
          );
          submitter = buttons.find((b) => !b.disabled) || null;
        } catch (_) {}
        if (submitter) el.form.requestSubmit(submitter);
        else el.form.requestSubmit();
        submitted = true;
      } catch (_) {
        submitted = false;
      }
    }
    if (!submitted) {
      pressEnter(el);
      submitted = true;
    }
    return submitted;
  };

  const pressKey = (a) => {
    const raw = String(a.key == null ? '' : a.key).trim();
    const aliases = {
      enter: 'Enter',
      return: 'Enter',
      escape: 'Escape',
      esc: 'Escape',
      tab: 'Tab',
      backspace: 'Backspace',
      arrowdown: 'ArrowDown',
      arrowup: 'ArrowUp',
      arrowleft: 'ArrowLeft',
      arrowright: 'ArrowRight',
      space: ' ',
    };
    const key = aliases[raw.toLowerCase()] || raw;
    const keyCodes = {
      Enter: 13,
      Escape: 27,
      Tab: 9,
      Backspace: 8,
      ArrowDown: 40,
      ArrowUp: 38,
      ArrowLeft: 37,
      ArrowRight: 39,
      ' ': 32,
    };
    const active = document.activeElement || document.body;

    let keyPos;
    if (active && active !== document.body && active !== document.documentElement) {
      keyPos = centerOfEl(active);
    } else {
      const host = document.querySelector('[' + OVERLAY_ATTR + ']');
      if (host && host.dataset.baX != null && host.dataset.baY != null) {
        keyPos = { rect: null, x: Number(host.dataset.baX), y: Number(host.dataset.baY) };
      } else {
        keyPos = { rect: null, x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) };
      }
    }
    showActionFx({
      x: keyPos.x,
      y: keyPos.y,
      rect: keyPos.rect,
      label: 'press ' + (key === ' ' ? 'Space' : key),
      ripple: false,
      press: false,
    });

    if (key === 'Backspace' && active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
      const proto = active.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      const nextValue = String(active.value || '').slice(0, -1);
      try {
        if (descriptor && descriptor.set) descriptor.set.call(active, nextValue);
        else active.value = nextValue;
      } catch (_) {
        active.value = nextValue;
      }
      active.dispatchEvent(new Event('input', { bubbles: true }));
      active.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, message: 'Deleted the last character in the focused field.' };
    }

    const code = keyCodes[key] || 0;
    const make = (type) => {
      const ev = new KeyboardEvent(type, {
        key,
        code: key === ' ' ? 'Space' : key,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      if (code) {
        try {
          Object.defineProperty(ev, 'keyCode', { get: () => code });
          Object.defineProperty(ev, 'which', { get: () => code });
        } catch (_) {}
      }
      return ev;
    };
    active.dispatchEvent(make('keydown'));
    if (key === 'Enter' || key === ' ') active.dispatchEvent(make('keypress'));
    active.dispatchEvent(make('keyup'));
    return { ok: true, message: 'Pressed ' + (key === ' ' ? 'Space' : key) + '.' };
  };

  const scroll = (a) => {
    const direction = String(a.direction || 'down').toLowerCase();
    const requested = Number(a.amount);
    const amount = Math.max(
      50,
      Math.min(10000, Number.isFinite(requested) && requested > 0 ? requested : Math.round(window.innerHeight * 0.8))
    );
    const docHeight = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0
    );
    const pageScrollable = docHeight > window.innerHeight + 2;
    const arrow = direction === 'up' || direction === 'top' ? '↑' : '↓';
    const dirLabel =
      direction === 'top' ? 'scroll to top' : direction === 'bottom' ? 'scroll to bottom' : 'scroll ' + direction;

    if (pageScrollable) {
      showActionFx({
        x: Math.round(window.innerWidth / 2),
        y: Math.round(window.innerHeight / 2),
        rect: null,
        label: arrow + ' ' + dirLabel,
        accent: true,
        ripple: false,
        press: false,
      });
      if (direction === 'up') window.scrollBy(0, -amount);
      else if (direction === 'top') window.scrollTo(0, 0);
      else if (direction === 'bottom') window.scrollTo(0, docHeight);
      else window.scrollBy(0, amount);
      return {
        ok: true,
        message:
          'Scrolled ' +
          direction +
          '. Now at y=' +
          Math.round(window.scrollY || 0) +
          ' of ' +
          Math.max(0, docHeight - window.innerHeight) +
          ' scrollable pixels (viewport ' +
          window.innerHeight +
          'px, page ' +
          docHeight +
          'px).',
      };
    }

    // The window itself is not scrollable (common in full-page web apps):
    // find the largest scrollable container and scroll that instead.
    let container = null;
    let bestArea = 0;
    for (const el of document.querySelectorAll('div, main, section, article, ul, ol, [role="main"], [role="feed"]')) {
      if (!isVisible(el)) continue;
      const style = window.getComputedStyle(el);
      if (!/(auto|scroll|overlay)/.test(style.overflowY)) continue;
      if (el.scrollHeight <= el.clientHeight + 10) continue;
      const rect = el.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area > bestArea) {
        bestArea = area;
        container = el;
      }
    }
    if (!container) {
      showToast('Nothing to scroll');
      return { ok: true, message: 'Nothing to scroll: the page is not scrollable.' };
    }
    const cpos = centerOfEl(container);
    showActionFx({
      x: cpos.x,
      y: cpos.y,
      rect: cpos.rect,
      label: arrow + ' ' + dirLabel,
      accent: true,
      ripple: false,
      press: false,
    });
    const maxScroll = container.scrollHeight - container.clientHeight;
    if (direction === 'up') container.scrollTop = Math.max(0, container.scrollTop - amount);
    else if (direction === 'top') container.scrollTop = 0;
    else if (direction === 'bottom') container.scrollTop = container.scrollHeight;
    else container.scrollTop = Math.min(maxScroll, container.scrollTop + amount);
    return {
      ok: true,
      message:
        'The window is not scrollable, so scrolled the main scrollable container ' +
        direction +
        '. Now at y=' +
        Math.round(container.scrollTop || 0) +
        ' of ' +
        Math.max(0, maxScroll) +
        ' scrollable pixels.',
    };
  };

  try {
    switch (action) {
      case 'snapshot':
        return snapshot();
      case 'click':
        return click(args || {});
      case 'type': {
        const result = typeText(args || {});
        if (result.ok && args && args.submit === true) {
          const el = getById(args.id);
          if (el) submitForm(el);
          result.message += ' and submitted.';
        }
        return result;
      }
      case 'press_key':
        return pressKey(args || {});
      case 'scroll':
        return scroll(args || {});
      case 'toast':
        showToast(args && args.text ? args.text : 'Done');
        return { ok: true, message: 'Toast shown.' };
      case 'hide_overlay':
        hideOverlay();
        return { ok: true, message: 'Overlay hidden.' };
      default:
        return { ok: false, error: 'Unknown page action: ' + String(action) };
    }
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}
