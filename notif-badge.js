/* ════════════════════════════════════════════════════════════════════
   GSTW — ONE NOTIFICATION BADGE, ONE SOURCE OF TRUTH
   ────────────────────────────────────────────────────────────────────
   Include on every member-app page, BEFORE the page's own inline script:

       <script src="notif-badge.js"></script>

   Then call either:
       window.GSTWNotif.refreshDot()      // just the dot
       window.GSTWNotif.getUnread()       // { userId, visible, unread, count }

   Why this file exists: the app currently has THREE different
   implementations that disagree with each other.

     app/notifications.html  -> app_notifications + notification_reads   CORRECT
     app/profile.html        -> app_notifications + notification_reads   CORRECT
        (its renderNavHints, though, queries `notifications` and filters
         n.type === 'broadcast' — `type` holds info/success/warning/alert,
         so that branch never matches. Broadcasts are identified by
         `category`, not `type`.)
     app/index.html          -> notifications + localStorage             WRONG

   The homepage version queries the wrong table, filters on the wrong
   field, and reads read-state from localStorage — which nothing else
   ever writes. Three independent reasons it can't work.
   ════════════════════════════════════════════════════════════════════ */

(function () {
  'use strict';

  var BROADCASTS = 'app_notifications';
  var READS      = 'notification_reads';

  function client() {
    if (typeof supabaseClient !== 'undefined' && supabaseClient) return supabaseClient;
    return null;
  }

  function parseAudience(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') { try { return JSON.parse(raw); } catch (e) { return null; } }
    return raw;
  }

  /* Which broadcasts may this user see?
     Mirrors the inbox exactly, plus one guard the inbox is missing —
     see the note about user-targeted rows below. */
  function visibleTo(row, userId, tier) {
    var aud = parseAudience(row.target_audience);

    if (aud && aud.type === 'tier' && aud.value !== tier) return false;

    /* GUARD: a row aimed at one specific user must not render for
       everyone else. The inbox only excludes tier mismatches, so if a
       personal message is ever mirrored into app_notifications with
       target_audience {"type":"user","value":...}, the current inbox
       would show it to the entire user base. Keep this check. */
    if (aud && (aud.type === 'user' || aud.type === 'personal')) {
      return aud.value === userId;
    }

    return true;
  }

  async function getUnread() {
    var c = client();
    if (!c) return null;

    var s = await c.auth.getSession();
    if (!s.data || !s.data.session) return null;
    var userId = s.data.session.user.id;

    var p = await c.from('profiles').select('subscription_tier').eq('id', userId).maybeSingle();
    var tier = (p.data && p.data.subscription_tier) || 'free';

    /* NOTE: `.gt('expires_at', now)` silently excludes NULL expiries.
       expires_at is now nullable, so trigger-generated notifications
       would be invisible to the badge while visible in the inbox.
       Handle both. */
    var now = new Date().toISOString();
    var res = await c.from(BROADCASTS)
      .select('id, target_audience, expires_at')
      .or('expires_at.is.null,expires_at.gt.' + now)
      .order('created_at', { ascending: false });

    if (res.error) {
      console.error('[notif-badge] query failed:', res.error.message);
      return null;
    }

    var visible = (res.data || []).filter(function (b) {
      return visibleTo(b, userId, tier);
    });

    var reads = await c.from(READS)
      .select('notification_id, read_at, dismissed_at')
      .eq('user_id', userId);

    var read = {};
    var dismissed = {};
    (reads.data || []).forEach(function (r) {
      if (r.read_at) read[r.notification_id] = true;
      if (r.dismissed_at) dismissed[r.notification_id] = true;
    });

    var unread = visible.filter(function (n) {
      return !read[n.id] && !dismissed[n.id];
    });

    return { userId: userId, tier: tier, visible: visible, unread: unread, count: unread.length };
  }

  function ensureDot(parentId, dotId, classes) {
    var parent = document.getElementById(parentId);
    if (!parent) return false;
    if (!document.getElementById(dotId)) {
      var d = document.createElement('div');
      d.id = dotId;
      d.className = classes;
      parent.appendChild(d);
    }
    return true;
  }

  function removeDot(dotId) {
    var d = document.getElementById(dotId);
    if (d) d.remove();
  }

  async function refreshDot() {
    var r = await getUnread();
    if (!r) return null;
    var on = r.count > 0;

    /* the homepage dot is a pre-existing element, toggled not created */
    var home = document.getElementById('homeNotifDot');
    if (home) home.classList.toggle('hidden', !on);

    /* profile + bottom nav dots are created by the badge script */
    if (on) {
      ensureDot('nav-notifications-icon', 'badge-bottom-nav',
        'absolute -top-1 -right-1 w-2.5 h-2.5 bg-red-600 border-2 border-white rounded-full z-50');
      ensureDot('profile-notifications-icon', 'badge-profile-menu',
        'absolute -top-1 -right-1 w-3 h-3 bg-red-600 border-2 border-white rounded-full z-50');
    } else {
      removeDot('badge-bottom-nav');
      removeDot('badge-profile-menu');
    }

    document.dispatchEvent(new CustomEvent('gstw:notifications', { detail: r }));
    return r;
  }

  window.GSTWNotif = {
    getUnread: getUnread,
    refreshDot: refreshDot,
    visibleTo: visibleTo
  };

  /* keep the old names working so existing call sites don't break */
  window.updateNotificationDot = refreshDot;
  window.updateNotificationBadges = refreshDot;

  /* re-check when the tab regains focus — cheap way to stay roughly live */
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) refreshDot();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', refreshDot);
  } else {
    refreshDot();
  }
})();
