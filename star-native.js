/* Redshift Warp: Taxi 962 - native bridge for the iPhone app.
   The game already calls these hooks (they do nothing in the browser preview):
     window.StarStore.buy(skuOrShipName, onDone) / .restore()   -> Apple in-app purchases
     window.StarAds.showRewarded(onReward, onSkip) / .showConsent() -> Google AdMob rewarded ads
   This file also schedules the daily-gift / free-spin reminders (local notifications, no server). */
(function () {
  'use strict';
  var C = window.Capacitor;
  if (!C || !(C.isNativePlatform ? C.isNativePlatform() : C.isNative)) return; // browser: leave the game as it is
  function plugin(name) { try { return (C.Plugins && C.Plugins[name]) || (C.registerPlugin && C.registerPlugin(name)) || null; } catch (e) { return null; } }
  var IAP = plugin('NativePurchases'), ADS = plugin('AdMob'), LN = plugin('LocalNotifications'), APP = plugin('App');
  function log() { try { console.log.apply(console, ['[star]'].concat([].slice.call(arguments))); } catch (e) {} }
  function get(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }

  /* ---------------- purchases (StoreKit through @capgo/native-purchases) ---------------- */
  // Ship names in the game -> App Store product IDs (non-consumable). Packs already use their product IDs.
  var SHIP_IDS = { 'Volt': 'ship_volt', 'Ricochet': 'ship_ricochet', 'StickyMag': 'ship_stickymag', 'Hell Clown': 'ship_hellclown', 'D.D': 'ship_dd', 'Winter Reaper': 'ship_winterreaper' };
  var SHIP_BY_ID = {}; Object.keys(SHIP_IDS).forEach(function (n) { SHIP_BY_ID[SHIP_IDS[n]] = n; });
  function grantShip(id) { var n = SHIP_BY_ID[id]; if (n && window.onShipBought) { try { window.onShipBought(n); } catch (e) {} } }
  function syncOwned(quiet) { // re-grants ships bought before (new phone, reinstall)
    if (!IAP || !IAP.getPurchases) return Promise.resolve(0);
    return IAP.getPurchases().then(function (r) {
      var list = (r && (r.purchases || r.transactions)) || [], n = 0;
      list.forEach(function (t) { var id = t.productIdentifier || t.productId; if (SHIP_BY_ID[id]) { grantShip(id); n++; } });
      return n;
    }).catch(function (e) { if (!quiet) log('getPurchases failed', e); return 0; });
  }
  window.StarStore = {
    buy: function (skuOrName, onDone) {
      if (!IAP) return;
      var id = SHIP_IDS[skuOrName] || skuOrName;
      IAP.purchaseProduct({ productIdentifier: id, productType: 'inapp', quantity: 1 }).then(function () {
        if (SHIP_BY_ID[id]) grantShip(id);
        if (typeof onDone === 'function') onDone();
      }).catch(function (e) { log('purchase cancelled or failed', id, e && e.message); });
    },
    restore: function () {
      if (!IAP) return;
      IAP.restorePurchases().then(function () { return syncOwned(false); }).catch(function (e) { log('restore failed', e); });
    }
  };
  setTimeout(function () { syncOwned(true); }, 4000);
  // Real prices from the App Store, in each player's own currency. The game shows these instead of its US prices.
  var ALL_IDS = ['gems_pouch', 'gems_sack', 'gems_chest', 'gems_vault', 'gems_hoard', 'coins_stack', 'coins_bag', 'coins_crate', 'coins_vault'].concat(Object.keys(SHIP_BY_ID));
  function loadPrices() {
    if (!IAP || !IAP.getProducts) return;
    IAP.getProducts({ productIdentifiers: ALL_IDS, productType: 'inapp' }).then(function (r) {
      var P = {}; ((r && r.products) || []).forEach(function (p) { var id = p.identifier || p.productIdentifier || p.productId; if (id && p.priceString) P[id] = p.priceString; });
      if (Object.keys(P).length) { window.StarPrices = P; if (window.onStarPrices) try { window.onStarPrices(); } catch (e) {} }
    }).catch(function (e) { log('getProducts failed', e && e.message); });
  }
  setTimeout(loadPrices, 2500);

  /* ---------------- rewarded ads (Google AdMob) ---------------- */
  // TEST ad unit from Google. Replace with the real rewarded ad unit ID at launch (and set TESTING to false).
  var REWARDED_ID = 'ca-app-pub-3940256099942544/1712485313', TESTING = true;
  var adsReady = false;
  if (ADS) {
    ADS.initialize({ initializeForTesting: TESTING }).then(function () {
      adsReady = true;
      return ADS.requestConsentInfo ? ADS.requestConsentInfo() : null;
    }).then(function (ci) {
      if (ci && ci.isConsentFormAvailable && ci.status === 'REQUIRED' && ADS.showConsentForm) return ADS.showConsentForm();
    }).then(function () {
      if (ADS.trackingAuthorizationStatus) return ADS.trackingAuthorizationStatus().then(function (s) { if (s && s.status === 'notDetermined' && ADS.requestTrackingAuthorization) return ADS.requestTrackingAuthorization(); });
    }).catch(function (e) { log('ads setup', e); });
  }
  window.StarAds = {
    // Apple rule: the game must still work when no ad loads, so a missing ad still gives the reward.
    showRewarded: function (onReward, onSkip) {
      if (!ADS || !adsReady) { onReward(); return; }
      var done = false, rewarded = false, hs = [];
      function finish(ok) { if (done) return; done = true; hs.forEach(function (h) { try { h.remove(); } catch (e) {} }); (ok ? onReward : (onSkip || function () {}))(); }
      function on(ev, fn) { try { var p = ADS.addListener(ev, fn); if (p && p.then) p.then(function (h) { hs.push(h); }); else if (p) hs.push(p); } catch (e) {} }
      on('onRewardedVideoAdReward', function () { rewarded = true; });
      on('onRewardedVideoAdDismissed', function () { finish(rewarded); });
      on('onRewardedVideoAdFailedToLoad', function () { finish(true); });
      on('onRewardedVideoAdFailedToShow', function () { finish(true); });
      var slow = setTimeout(function () { finish(true); }, 9000); // no ad after 9 s: just give the reward
      ADS.prepareRewardVideoAd({ adId: REWARDED_ID, isTesting: TESTING }).then(function () {
        clearTimeout(slow); return ADS.showRewardVideoAd();
      }).then(function (item) { if (item) rewarded = true; }).catch(function () { clearTimeout(slow); finish(true); });
    },
    showConsent: function () { if (ADS && ADS.showPrivacyOptionsForm) ADS.showPrivacyOptionsForm().catch(function () {}); }
  };

  /* ---------------- reminders (local notifications, scheduled on the phone) ---------------- */
  var ID_GIFT = 9601, ID_SPIN = 9602, ID_BACK = 9603;
  function dayKey(d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function at(daysAhead, hour) { var d = new Date(); d.setDate(d.getDate() + daysAhead); d.setHours(hour, 0, 0, 0); return d; }
  function askPermissionOnce() { // asked once, after the player has finished at least one run
    if (!LN || localStorage.getItem('scNotifAsked')) return;
    if ((get('scStats', {}).runs || 0) < 1) return;
    localStorage.setItem('scNotifAsked', '1');
    LN.requestPermissions().catch(function () {});
  }
  function schedule() {
    if (!LN) return;
    LN.checkPermissions().then(function (p) {
      if (!p || p.display !== 'granted') return;
      var now = new Date(), today = dayKey(now), cal = get('scCal', {}), whl = get('scWheel', {}), list = [];
      var giftAt = cal.last === today ? at(1, 10) : (now.getHours() < 19 ? at(0, 19) : at(1, 10));
      list.push({ id: ID_GIFT, title: 'Your daily gift is ready', body: 'Taxi 962, HQ has a gift waiting for you. Keep your streak going!', schedule: { at: giftAt } });
      if (whl.day === today && whl.free === 0) list.push({ id: ID_SPIN, title: 'Free spin is back', body: 'Your free Lucky Wheel spin has recharged.', schedule: { at: at(1, 18) } });
      list.push({ id: ID_BACK, title: 'The belt needs you', body: 'Vorgaroth is still out there. Jump back in, pilot.', schedule: { at: at(3, 12) } });
      return LN.cancel({ notifications: [{ id: ID_GIFT }, { id: ID_SPIN }, { id: ID_BACK }] }).catch(function () {}).then(function () { return LN.schedule({ notifications: list }); });
    }).catch(function (e) { log('reminders', e); });
  }
  document.addEventListener('visibilitychange', function () { if (document.hidden) schedule(); else askPermissionOnce(); });
  if (APP && APP.addListener) { try { APP.addListener('pause', schedule); APP.addListener('resume', askPermissionOnce); } catch (e) {} }
  setTimeout(askPermissionOnce, 8000);
  log('native bridge ready');
})();
