/*
 * Shared nav, breadcrumb and footer for RVA Tonight subpages.
 * Put <script src="/site-layout.js"></script> as the first thing inside <body> (nav + breadcrumb),
 * wrap the page's own content in <main class="subpage-main"><div class="container subpage-content">,
 * and put <script src="/site-layout.js" data-part="footer"></script> after </main> (footer).
 * /page-template.html has all of this ready to copy.
 * The breadcrumb uses <body data-breadcrumb="Page name">, or the page title before " — ".
 *
 * Menu links live in NAV_LINKS and FOOTER_LINKS below. The home page (index.html)
 * has its own copy of the menu, so add a new link there too.
 */
(function () {
  var NAV_LINKS = [
    { href: '/#features', label: 'Features' },
    { href: '/#how-it-works', label: 'How It Works' },
    { href: '/submit-event.html', label: 'Submit an Event' },
    { href: '/#download', label: 'Get the App', cta: true }
  ];
  var FOOTER_LINKS = [
    { href: '/submit-event.html', label: 'Submit an Event' },
    { href: '/terms.html', label: 'Terms of Service' },
    { href: '/privacy.html', label: 'Privacy Policy' },
    { href: 'mailto:hello@rvatonight.com', label: 'Contact' }
  ];

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  var path = location.pathname.replace(/\/index\.html$/, '/').replace(/\.html$/, '');
  function isCurrent(href) {
    var p = href.replace(/\.html$/, '');
    return p.charAt(0) === '/' && p.indexOf('#') === -1 && p !== '/' && p === path;
  }
  function link(l, extraClass) {
    var cls = [l.cta ? 'nav-cta' : '', extraClass || ''].join(' ').trim();
    return '<a href="' + esc(l.href) + '"' + (cls ? ' class="' + cls + '"' : '') +
      (isCurrent(l.href) ? ' aria-current="page"' : '') + '>' + esc(l.label) + '</a>';
  }

  var pageName = document.body.getAttribute('data-breadcrumb') ||
    document.title.split(/\s+[—|–-]\s+/)[0];

  var navHtml =
    '<nav class="site-nav" id="nav" aria-label="Main">' +
      '<div class="container">' +
        '<a href="/" class="nav-logo" aria-label="RVA Tonight home"><span>RVA</span><span class="accent">Tonight</span></a>' +
        '<div class="nav-links" id="navLinks">' + NAV_LINKS.map(function (l) { return link(l); }).join('') + '</div>' +
        '<button class="mobile-menu-btn" type="button" aria-label="Toggle menu" aria-controls="navLinks" aria-expanded="false">' +
          '<svg width="24" height="24" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
            '<path stroke-linecap="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16"/>' +
          '</svg>' +
        '</button>' +
      '</div>' +
    '</nav>';

  var crumbHtml =
    '<div class="container subpage-top">' +
      '<nav class="breadcrumb" aria-label="Breadcrumb"><ol>' +
        '<li><a href="/">Home</a></li>' +
        '<li aria-current="page">' + esc(pageName) + '</li>' +
      '</ol></nav>' +
    '</div>';

  var footerHtml =
    '<footer class="site-footer">' +
      '<div class="container">' +
        '<div class="footer-left">' +
          '<a href="/" class="footer-logo"><span>RVA </span><span class="accent">Tonight</span></a>' +
          '<span class="footer-tagline">Your city. Right now.</span>' +
        '</div>' +
        '<div class="footer-links">' + FOOTER_LINKS.map(function (l) { return link(l); }).join('') + '</div>' +
        '<div class="footer-bottom">&copy; ' + new Date().getFullYear() + ' RVA Tonight. Made in Richmond, VA.</div>' +
      '</div>' +
    '</footer>';

  // Each part goes in where its script tag sits, as the page loads, so nothing pops in late.
  var me = document.currentScript;
  var part = me && me.getAttribute('data-part');

  if (part !== 'footer') {
    if (me) me.insertAdjacentHTML('beforebegin', navHtml + crumbHtml);
    else document.body.insertAdjacentHTML('afterbegin', navHtml + crumbHtml);
    return;
  }

  me.insertAdjacentHTML('beforebegin', footerHtml);

  var nav = document.getElementById('nav');
  var links = document.getElementById('navLinks');
  if (!nav || !links) return;
  var btn = nav.querySelector('.mobile-menu-btn');
  btn.addEventListener('click', function () {
    var open = links.classList.toggle('open');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  links.querySelectorAll('a').forEach(function (a) {
    a.addEventListener('click', function () {
      links.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    });
  });
  function onScroll() { nav.classList.toggle('scrolled', window.scrollY > 40); }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
})();
