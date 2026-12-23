/*
 * PostHog web analytics for rvatonightapp.com.
 * Loaded in the <head> of every page with <script src="/analytics.js"></script>.
 *
 * The project token is PostHog's public, write-only key, made to ship in web
 * pages (it can send events but cannot read any data). Until it is filled in,
 * nothing loads and nothing is sent.
 *
 * Page views, page leaves and clicks are captured automatically. For a custom
 * event, call rvtTrack("event_name", { some: "property" }); calls made before
 * PostHog has loaded are queued and sent once it has.
 */
(function () {
  var POSTHOG_PROJECT_TOKEN = 'phc_vPJCmJaffQ7buwxog84vRioD7i8XfBQnGYsviBUsNMfQ';
  // US cloud. Use 'https://eu.i.posthog.com' if the PostHog project is in the EU.
  var POSTHOG_HOST = 'https://us.i.posthog.com';

  var queue = [];
  var ready = false;
  window.rvtTrack = function (event, props) {
    if (!POSTHOG_PROJECT_TOKEN) return;
    try {
      if (ready && window.posthog) window.posthog.capture(event, props || {});
      else queue.push([event, props || {}]);
    } catch (e) { /* analytics must never break the page */ }
  };

  if (!POSTHOG_PROJECT_TOKEN) return;

  var s = document.createElement('script');
  s.async = true;
  s.crossOrigin = 'anonymous';
  s.src = POSTHOG_HOST.replace('.i.posthog.com', '-assets.i.posthog.com') + '/static/array.js';
  s.onload = function () {
    if (!window.posthog || typeof window.posthog.init !== 'function') return;
    window.posthog.init(POSTHOG_PROJECT_TOKEN, {
      api_host: POSTHOG_HOST,
      defaults: '2026-08-30',
      // Nobody signs in on the site, so every visitor stays anonymous.
      person_profiles: 'identified_only',
      // No screen recordings of visitors.
      disable_session_recording: true,
      loaded: function (ph) {
        ready = true;
        queue.forEach(function (q) { ph.capture(q[0], q[1]); });
        queue = [];
      }
    });
  };
  document.head.appendChild(s);
})();
