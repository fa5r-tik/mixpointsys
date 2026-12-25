/* ==========================================================================
   MIX POINT RECEPTION POS - FRONTEND LOGIC (app.js)
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const qrInput = document.getElementById('qrInput');
  const scannerForm = document.getElementById('scannerForm');
  const serverStatus = document.getElementById('serverStatus');
  const statusBanner = document.getElementById('statusBanner');
  const statusIcon = document.getElementById('statusIcon');
  const statusTitle = document.getElementById('statusTitle');
  const statusDesc = document.getElementById('statusDesc');

  const customerCard = document.getElementById('customerCard');
  const custAvatar = document.getElementById('custAvatar');
  const custName = document.getElementById('custName');
  const custStatusBadge = document.getElementById('custStatusBadge');
  const custSpaceBadge = document.getElementById('custSpaceBadge');
  const custCheckInStatus = document.getElementById('custCheckInStatus');
  const custBalance = document.getElementById('custBalance');
  const custId = document.getElementById('custId');
  const custPhone = document.getElementById('custPhone');
  const custEmail = document.getElementById('custEmail');
  const custQrCode = document.getElementById('custQrCode');
  const btnToggleCheckIn = document.getElementById('btnToggleCheckIn');
  const debugVal = document.getElementById('debugVal');
  const occupancyText = document.getElementById('occupancyText');

  // Modal Elements - QR/Barcode Modal
  const qrModal = document.getElementById('qrModal');
  const modalCustName = document.getElementById('modalCustName');
  const modalCustId = document.getElementById('modalCustId');
  const modalQrImg = document.getElementById('modalQrImg');
  const modalRawCode = document.getElementById('modalRawCode');

  // Modal Elements - Thermal Receipt Modal
  const receiptModal = document.getElementById('receiptModal');
  const rcptNo = document.getElementById('rcptNo');
  const rcptDate = document.getElementById('rcptDate');
  const rcptName = document.getElementById('rcptName');
  const rcptId = document.getElementById('rcptId');
  const rcptPhone = document.getElementById('rcptPhone');
  const rcptCheckIn = document.getElementById('rcptCheckIn');
  const rcptCheckOut = document.getElementById('rcptCheckOut');
  const rcptDuration = document.getElementById('rcptDuration');
  const rcptRate = document.getElementById('rcptRate');
  const rcptTotalCost = document.getElementById('rcptTotalCost');
  const rcptBalance = document.getElementById('rcptBalance');

  let currentCustomer = null;
  let currentModalQrCode = '';
  let allCustomersList = [];
  let modalTargetCustomerId = null;
  let globalHourlyRate = Number(localStorage.getItem('mixpoint_hourly_rate')) || 25;

  window.updateGlobalRate = async function (val) {
    const num = Math.round(Number(val));
    if (num > 0) {
      globalHourlyRate = num;
      localStorage.setItem('mixpoint_hourly_rate', num);

      // Update checkInHourlyRate on customer card if customer is not in space
      const cardRateInput = document.getElementById('checkInHourlyRate');
      if (cardRateInput && currentCustomer && !currentCustomer.inSpace) {
        cardRateInput.value = num;
        const matchingChip = document.querySelector(`#cardRateChips .btn-rate-chip[data-rate="${num}"]`);
        selectCardRateChip(num, matchingChip);
      }

      // Update in-memory customer records who are not currently in space
      if (Array.isArray(allCustomersList)) {
        allCustomersList.forEach(c => {
          if (!c.inSpace) c.hourlyRate = num;
        });
      }
      if (currentCustomer && !currentCustomer.inSpace) {
        currentCustomer.hourlyRate = num;
      }

      // Persist global rate to backend
      try {
        await fetch('/api/settings/global-rate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ globalHourlyRate: num })
        });
      } catch (err) {
        console.warn('Failed to sync global rate with server:', err);
      }

      loadCustomerRoster();
    }
  };

  function calculateClientProgressiveCost(totalMinutes, pricingVersion, customHourlyRate) {
    let pv = pricingVersion || window.currentActivePricingVersion;
    if (customHourlyRate && Number(customHourlyRate) > 0 && (!pv || pv.id === 'pv_standard_v1' || pv.scheduleId === 'sched_standard' || pv.isFallback || (Array.isArray(pv.tiers) && pv.tiers.length === 1))) {
      pv = {
        ...(pv || {}),
        tiers: [{ hour: 1, price: Number(customHourlyRate), isFree: false }],
        postFinalTierRate: Number(customHourlyRate)
      };
    }

    // Helper for tier cumulative cost under the deterministic integer remainder allocation policy
    function getTierCumulative(mins, rate, partialPolicy = 'prorated') {
      const p = Math.max(0, Math.round(Number(rate) || 0));
      const m = Math.max(0, Math.min(60, Math.round(Number(mins) || 0)));
      if (p === 0) return 0;
      if (m >= 60 || partialPolicy === 'full_hour') return p;
      if (m < 20) return 0;

      const base = Math.floor(p / 3);
      const rem = p % 3;
      const i1 = rem > 0 ? base + 1 : base;
      const i2 = base;

      if (m >= 40) return i1 + i2;
      return i1;
    }

    if (!pv || !pv.tiers || pv.tiers.length === 0) {
      const rate = customHourlyRate ? Number(customHourlyRate) : (pv && pv.postFinalTierRate ? Number(pv.postFinalTierRate) : globalHourlyRate);
      const minPolicy = (pv && pv.minChargePolicy) ? pv.minChargePolicy : 'none';
      if (minPolicy === 'first_hour' && totalMinutes <= 60) return rate;
      const fullHours = Math.floor(totalMinutes / 60);
      const remMins = totalMinutes % 60;
      let total = fullHours * rate;
      total += getTierCumulative(remMins, rate, 'prorated');
      return Math.round(total);
    }

    const tiers = pv.tiers;
    const tiersMap = new Map();
    tiers.forEach(t => tiersMap.set(t.hour, t.price));
    const finalTierPrice = tiers[tiers.length - 1].price;
    const postFinalTierMode = pv.postFinalTierMode || 'repeat_last';
    const postFinalTierRate = Number(pv.postFinalTierRate) >= 0 ? Number(pv.postFinalTierRate) : 25;
    const partialHourPolicy = pv.partialHourPolicy || 'prorated';
    const minChargePolicy = pv.minChargePolicy || 'none';
    const minChargeAmount = Number(pv.minChargeAmount) || 0;

    let cost = 0;
    if (minChargePolicy === 'first_hour' && totalMinutes <= 60) {
      cost = tiersMap.has(1) ? tiersMap.get(1) : finalTierPrice;
    } else {
      let remaining = totalMinutes;
      let hr = 1;
      while (remaining > 0) {
        const mins = Math.min(60, remaining);
        remaining -= mins;
        let rate = tiersMap.has(hr) ? tiersMap.get(hr) : (postFinalTierMode === 'fixed_rate' ? postFinalTierRate : finalTierPrice);
        cost += getTierCumulative(mins, rate, partialHourPolicy);
        hr++;
      }
    }

    if (minChargePolicy === 'fixed_minimum' && cost < minChargeAmount) {
      cost = minChargeAmount;
    }

    return Math.round(cost);
  }
  window.calculateClientProgressiveCost = calculateClientProgressiveCost;

  function calculateLiveCost(timestamp, hourlyRate, wifiCardsCount = 1, orders = []) {
    if (!timestamp) return '0.00 EGP';
    const checkInDate = new Date(timestamp);
    if (isNaN(checkInDate.getTime())) return '0.00 EGP';

    const diffMs = Math.max(0, Date.now() - checkInDate.getTime());
    const totalMinutes = Math.max(1, Math.floor(diffMs / 60000));
    const rate = Number(hourlyRate) || globalHourlyRate;
    const roundedTimeCost = calculateClientProgressiveCost(totalMinutes, window.currentActivePricingVersion, rate);

    const totalCards = Math.max(1, Number(wifiCardsCount) || 1);
    const extraCards = Math.max(0, totalCards - 1);
    const wifiFee = extraCards * 5;
    const ordersList = Array.isArray(orders) ? orders : [];
    const ordersTotal = typeof orders === 'number' ? orders : ordersList.reduce((sum, o) => sum + (Number(o.price) || 0), 0);
    const totalCost = roundedTimeCost + wifiFee + ordersTotal;
    return `${totalCost.toFixed(2)} EGP`;
  }

  window.selectCardRateChip = function (rate, btn) {
    const container = document.getElementById('cardRateChips');
    if (container) {
      container.querySelectorAll('.btn-rate-chip').forEach(c => c.classList.remove('active'));
    }
    if (btn) {
      btn.classList.add('active');
    } else if (container) {
      const targetBtn = container.querySelector(`.btn-rate-chip[data-rate="${rate}"]`);
      if (targetBtn) targetBtn.classList.add('active');
    }

    const input = document.getElementById('checkInHourlyRate');
    if (input) input.value = rate;
  };

  window.selectModalRateChip = function (rate, btn) {
    const container = document.getElementById('modalRateChips');
    if (container) {
      container.querySelectorAll('.btn-rate-chip').forEach(c => c.classList.remove('active'));
    }
    if (btn) {
      btn.classList.add('active');
    } else if (container) {
      const targetBtn = container.querySelector(`.btn-rate-chip[data-rate="${rate}"]`);
      if (targetBtn) targetBtn.classList.add('active');
    }

    const input = document.getElementById('checkinModalRate');
    if (input) input.value = rate;
  };

  // Card Check-Out Discount Handlers
  window.handleCardDiscountChange = function () {
    if (!currentCustomer || !currentCustomer.inSpace) return;
    const rate = Number(currentCustomer.hourlyRate) || globalHourlyRate;
    const totalCards = Math.max(1, Number(currentCustomer.wifiCardsCount) || 1);
    const orders = Array.isArray(currentCustomer.orders) ? currentCustomer.orders : [];
    const ordersTotal = orders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);
    const extraCards = Math.max(0, totalCards - 1);
    const wifiFee = extraCards * 5;

    let timeCost = rate;
    if (currentCustomer.checkInTimestamp) {
      const checkInDate = new Date(currentCustomer.checkInTimestamp);
      if (!isNaN(checkInDate.getTime())) {
        const diffMs = Math.max(0, Date.now() - checkInDate.getTime());
        const totalMinutes = Math.max(1, Math.floor(diffMs / 60000));
        timeCost = calculateClientProgressiveCost(totalMinutes, window.currentActivePricingVersion, rate);
      }
    }
    const subtotal = Math.round((timeCost + wifiFee + ordersTotal) * 10) / 10;

    const discInput = document.getElementById('custCheckoutDiscountInput');
    const discount = discInput ? Math.max(0, Number(discInput.value) || 0) : 0;
    const netTotal = Math.max(0, Math.round((subtotal - discount) * 10) / 10);

    const subtotalEl = document.getElementById('custLiveSubtotalVal');
    const discountEl = document.getElementById('custLiveDiscountVal');
    const netTotalEl = document.getElementById('custLiveNetTotalVal');
    const badgeEl = document.getElementById('custLiveDiscountBadge');

    if (subtotalEl) subtotalEl.textContent = `${subtotal.toFixed(2)} EGP`;
    if (discountEl) discountEl.textContent = `${discount.toFixed(2)} EGP`;
    if (netTotalEl) netTotalEl.textContent = `${netTotal.toFixed(2)} EGP`;
    if (badgeEl) {
      if (discount === 0) {
        badgeEl.textContent = 'بدون خصم (0 ج)';
        badgeEl.style.color = '#fbbf24';
      } else if (netTotal === 0 && subtotal > 0) {
        badgeEl.textContent = '🎁 مجاني بالكامل (100%)';
        badgeEl.style.color = '#34d399';
      } else {
        badgeEl.textContent = `خصم ${discount.toFixed(2)} ج`;
        badgeEl.style.color = '#f87171';
      }
    }

    // Update active chip state
    const container = document.getElementById('custDiscountChips');
    if (container) {
      container.querySelectorAll('.btn-discount-chip').forEach(c => {
        const d = c.getAttribute('data-discount');
        if (d === 'free') {
          if (discount >= subtotal && subtotal > 0) c.classList.add('active');
          else c.classList.remove('active');
        } else {
          if (Number(d) === discount) c.classList.add('active');
          else c.classList.remove('active');
        }
      });
    }
  };

  window.selectCardDiscountChip = function (val, btn) {
    if (!currentCustomer) return;
    const discInput = document.getElementById('custCheckoutDiscountInput');
    if (!discInput) return;

    if (val === 'free') {
      const rate = Number(currentCustomer.hourlyRate) || globalHourlyRate;
      const totalCards = Math.max(1, Number(currentCustomer.wifiCardsCount) || 1);
      const orders = Array.isArray(currentCustomer.orders) ? currentCustomer.orders : [];
      const ordersTotal = orders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);
      const extraCards = Math.max(0, totalCards - 1);
      const wifiFee = extraCards * 5;

      let timeCost = rate;
      if (currentCustomer.checkInTimestamp) {
        const checkInDate = new Date(currentCustomer.checkInTimestamp);
        if (!isNaN(checkInDate.getTime())) {
          const diffMs = Math.max(0, Date.now() - checkInDate.getTime());
          const totalMinutes = Math.max(1, Math.floor(diffMs / 60000));
          timeCost = calculateClientProgressiveCost(totalMinutes, window.currentActivePricingVersion, rate);
        }
      }
      const subtotal = Math.round((timeCost + wifiFee + ordersTotal) * 10) / 10;
      discInput.value = subtotal;
    } else {
      discInput.value = Number(val) || 0;
    }

    handleCardDiscountChange();
  };

  // Direct Save Pending Discount from Customer Card for Scanner
  window.saveCardPendingDiscount = async function () {
    if (!currentCustomer || !currentCustomer.inSpace) {
      alert('يرجى اختيار عميل متواجد داخل المكان لتفعيل الخصم');
      return;
    }
    const custId = currentCustomer.id;
    const discInput = document.getElementById('custCheckoutDiscountInput');
    const discount = discInput ? Math.max(0, Number(discInput.value) || 0) : 0;

    const btnSave = document.getElementById('btnSaveCardPendingDiscount');
    const hintEl = document.getElementById('custCardDiscountSavedHint');
    if (btnSave) {
      btnSave.disabled = true;
      btnSave.textContent = 'جاري الحفظ...';
    }

    try {
      const res = await fetch(`/api/customers/${custId}/discount`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ discount })
      });
      const result = await res.json();
      if (result.success) {
        currentCustomer.pendingDiscount = discount;
        loadCustomerRoster();
        playAudioFeedback(true);
        if (hintEl) {
          hintEl.textContent = discount > 0 ? `✅ تم تثبيت خصم ${discount} ج للاسكانر!` : '✅ تم إلغاء الخصم المسبق';
          hintEl.style.color = '#34d399';
          setTimeout(() => { if (hintEl) hintEl.textContent = ''; }, 4000);
        }
        setBannerState('success', `🏷️ ${result.message}`, discount > 0 ? `جاهز لتسجيل الخروج بالاسكانر بخصم ${discount} EGP` : 'تم إلغاء الخصم');
      } else {
        alert(result.message || 'فشل حفظ الخصم');
      }
    } catch (err) {
      console.error('Error saving pending discount from card:', err);
      alert('حدث خطأ أثناء حفظ الخصم');
    } finally {
      if (btnSave) {
        btnSave.disabled = false;
        btnSave.innerHTML = '💾 حفظ وتفعيل الخصم لجهاز الاسكانر';
      }
    }
  };

  // Time & Duration Helpers
  function formatHHMM(date) {
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
  }

  function calculateLiveDuration(timestamp) {
    if (!timestamp) return '0 دقيقة';
    const checkInDate = new Date(timestamp);
    if (isNaN(checkInDate.getTime())) return '0 دقيقة';

    const diffMs = Math.max(0, Date.now() - checkInDate.getTime());
    const totalMinutes = Math.floor(diffMs / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;

    if (hours > 0 && mins > 0) {
      return `${hours} ساعة و ${mins} دقيقة`;
    } else if (hours > 0) {
      return `${hours} ساعة`;
    } else {
      return `${mins} دقيقة`;
    }
  }

  window.selectCardTimeChip = function (offsetMinutes, btn) {
    const container = document.getElementById('cardTimeChips');
    if (container) {
      container.querySelectorAll('.btn-time-chip').forEach(c => c.classList.remove('active'));
    }
    if (btn) {
      btn.classList.add('active');
    } else if (container) {
      const targetBtn = container.querySelector(`.btn-time-chip[data-offset="${offsetMinutes}"]`);
      if (targetBtn) targetBtn.classList.add('active');
    }

    const badge = document.getElementById('checkInOffsetBadge');
    if (badge) {
      if (offsetMinutes === 0) badge.textContent = '⚡ الآن (مباشر)';
      else if (offsetMinutes < 0) badge.textContent = `⏱️ قبل ${Math.abs(offsetMinutes)} دقيقة`;
    }

    const input = document.getElementById('customCheckInTime');
    if (input) {
      const targetDate = new Date(Date.now() + offsetMinutes * 60000);
      input.value = formatHHMM(targetDate);
    }
  };

  window.selectModalTimeChip = function (offsetMinutes, btn) {
    const container = document.getElementById('modalTimeChips');
    if (container) {
      container.querySelectorAll('.btn-time-chip').forEach(c => c.classList.remove('active'));
    }
    if (btn) {
      btn.classList.add('active');
    } else if (container) {
      const targetBtn = container.querySelector(`.btn-time-chip[data-offset="${offsetMinutes}"]`);
      if (targetBtn) targetBtn.classList.add('active');
    }

    const input = document.getElementById('checkinModalTime');
    if (input) {
      const targetDate = new Date(Date.now() + offsetMinutes * 60000);
      input.value = formatHHMM(targetDate);
    }
  };

  // Hardware Scanner Global Keyboard Wedge Interceptor
  let scannerBuffer = '';
  let lastKeyTime = Date.now();
  let scannerTimer = null;

  // 0. Arabic Keyboard Layout to English Normalizer
  function normalizeScannerInput(str) {
    const arToEnMap = {
      'ض': 'q', 'ص': 'w', 'ث': 'e', 'ق': 'r', 'ف': 't', 'غ': 'y', 'ع': 'u', 'ه': 'i', 'خ': 'o', 'ح': 'p',
      'ج': '[', 'د': ']', 'ش': 'a', 'س': 's', 'ي': 'd', 'ب': 'f', 'ل': 'g', 'ا': 'h', 'ت': 'j', 'ن': 'k',
      'م': 'l', 'ك': ';', 'ط': '\'', 'ئ': 'z', 'ء': 'x', 'ؤ': 'c', 'ر': 'v', 'لا': 'b', 'ى': 'n', 'ة': 'm',
      '’': 'm', '÷': 'i', 'ْ': 'x', '؛': 'p', '×': 'o', 'آ': 'i', '}': 't', 'ٍ': 's', 'أ': 'h', 'ـ': 'j',
      'ذ': '`', 'ك': ';', 'ظ': '/'
    };
    return str.split('').map(ch => arToEnMap[ch] || ch).join('').toUpperCase();
  }

  // 1. Helper to ensure input focus without displacing page viewport
  function ensureInputFocus() {
    if (typeof currentActiveTab !== 'undefined' && currentActiveTab !== 'pos') return;
    const anyModal = document.querySelector('.modal-overlay:not(.hidden)');
    if (anyModal) return;
    setTimeout(() => {
      if (qrInput && (!document.activeElement || document.activeElement.tagName !== 'INPUT')) {
        try {
          qrInput.focus({ preventScroll: true });
        } catch {}
      }
    }, 10);
  }

  // 2. Check Backend Server Health
  async function checkServerHealth() {
    try {
      const res = await fetch('/api/health');
      if (res.ok) {
        if (serverStatus) {
          serverStatus.classList.add('online');
          const statusTxt = serverStatus.querySelector('.status-text');
          if (statusTxt) statusTxt.textContent = 'Server: Online (Port 3000)';
        }
      }
    } catch (err) {
      if (serverStatus) {
        serverStatus.classList.remove('online');
        const statusTxt = serverStatus.querySelector('.status-text');
        if (statusTxt) statusTxt.textContent = 'Server: Offline';
      }
    }
  }

  // 3. Audio Feedback synth via Web Audio API
  function playAudioFeedback(isSuccess) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.connect(gain);
      gain.connect(ctx.destination);

      if (isSuccess) {
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.08);
        gain.gain.setValueAtTime(0.15, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.25);
        osc.start();
        osc.stop(ctx.currentTime + 0.25);
      } else {
        osc.frequency.setValueAtTime(300, ctx.currentTime);
        osc.frequency.setValueAtTime(200, ctx.currentTime + 0.1);
        gain.gain.setValueAtTime(0.2, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
        osc.start();
        osc.stop(ctx.currentTime + 0.3);
      }
    } catch (e) {
      // Audio fallback ignore
    }
  }

  // 4. Set Banner Visual Status
  function setBannerState(type, title, desc) {
    if (!statusBanner) return;
    statusBanner.className = `status-banner ${type}`;
    if (statusTitle) statusTitle.textContent = title;
    if (statusDesc) statusDesc.textContent = desc;

    if (statusIcon) {
      if (type === 'success') {
        statusIcon.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
      } else if (type === 'error') {
        statusIcon.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;
      } else {
        statusIcon.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>`;
      }
    }
  }

  // 5. Render Customer Details Card with Full Null Safety
  function renderCustomerDetails(cust) {
    if (!cust) return;
    currentCustomer = cust;

    const initials = cust.name
      ? cust.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase()
      : 'CU';

    if (custAvatar) custAvatar.textContent = initials;
    if (custName) custName.textContent = cust.name || 'Unknown';
    if (custId) custId.textContent = cust.id || '-';
    if (custPhone) custPhone.textContent = cust.phone || '-';
    if (custEmail) custEmail.textContent = cust.email || '-';
    if (custQrCode) custQrCode.textContent = cust.qrCode || '-';
    if (custBalance) custBalance.textContent = `EGP ${cust.balance ? cust.balance.toLocaleString() : 0}`;

    const checkInTimeBox = document.getElementById('checkInTimeBox');
    const activeStayBox = document.getElementById('activeStayBox');
    const custLiveStayDuration = document.getElementById('custLiveStayDuration');
    const custLiveStayCost = document.getElementById('custLiveStayCost');
    const custLiveStayRate = document.getElementById('custLiveStayRate');
    const custLiveCheckInTime = document.getElementById('custLiveCheckInTime');
    const checkInHourlyRate = document.getElementById('checkInHourlyRate');
    const activeOrdersBox = document.getElementById('activeOrdersBox');
    const custOrdersCountBadge = document.getElementById('custOrdersCountBadge');
    const custOrdersList = document.getElementById('custOrdersList');
    const custOrdersTotalBar = document.getElementById('custOrdersTotalBar');
    const custOrdersTotalVal = document.getElementById('custOrdersTotalVal');

    if (cust.inSpace) {
      if (custSpaceBadge) {
        custSpaceBadge.textContent = '🟢 في المكان حالياً';
        custSpaceBadge.className = 'badge badge-in';
      }
      const rate = cust.hourlyRate || globalHourlyRate;
      const totalCards = Math.max(1, Number(cust.wifiCardsCount) || 1);
      const extraCards = Math.max(0, totalCards - 1);
      const wifiFee = extraCards * 5;
      const orders = Array.isArray(cust.orders) ? cust.orders : [];
      const ordersTotal = orders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);

      if (custCheckInStatus) {
        const liveDur = calculateLiveDuration(cust.checkInTimestamp);
        const liveCost = calculateLiveCost(cust.checkInTimestamp, rate, totalCards, orders);
        const ordersStatusText = ordersTotal > 0 ? ` + طلبات: ${ordersTotal}ج` : '';
        custCheckInStatus.textContent = `🟢 مسجل دخول (منذ ${cust.checkInTime || 'الآن'} — مرّ ${liveDur} • التكلفة: ${liveCost}${ordersStatusText})`;
        custCheckInStatus.style.color = '#10b981';
      }
      if (btnToggleCheckIn) {
        btnToggleCheckIn.textContent = '🔴 تسجيل مغادرة المكان وطباعة الإيصال (Check-Out)';
        btnToggleCheckIn.className = 'btn btn-primary btn-checkout';
      }

      if (checkInTimeBox) checkInTimeBox.classList.add('hidden');
      if (activeStayBox) {
        activeStayBox.classList.remove('hidden');
        if (custLiveStayDuration) custLiveStayDuration.textContent = calculateLiveDuration(cust.checkInTimestamp);
        if (custLiveStayCost) custLiveStayCost.textContent = calculateLiveCost(cust.checkInTimestamp, rate, totalCards, orders);
        const extraNote = extraCards > 0 ? ` + ${wifiFee}ج (${extraCards} كارت إضافي)` : ' + كارت 2GB مجاناً';
        const ordersNote = ordersTotal > 0 ? ` + طلبات ${ordersTotal.toFixed(2)}ج` : '';
        if (custLiveStayRate) custLiveStayRate.textContent = `بمعدل ${rate} EGP/ساعة${extraNote}${ordersNote}`;
        if (custLiveCheckInTime) custLiveCheckInTime.textContent = cust.checkInTime || '--:--';
      }

      // Render Orders Section
      if (activeOrdersBox) {
        activeOrdersBox.classList.remove('hidden');
        if (custOrdersCountBadge) {
          custOrdersCountBadge.textContent = ordersTotal > 0
            ? `${orders.length} طلبات • ${ordersTotal.toFixed(2)} EGP`
            : `${orders.length} طلبات`;
        }
        if (custOrdersList) {
          if (orders.length === 0) {
            custOrdersList.innerHTML = `<div class="orders-empty-state">لا توجد طلبات إضافية حتى الآن. اضغط <strong>➕ إضافة طلب</strong> لإضافة شاي أو مشروبات لحساب العميل.</div>`;
          } else {
            custOrdersList.innerHTML = orders.map(o => `
              <div class="order-pill">
                <span class="order-pill-name">☕ ${escapeHtml(o.name)}</span>
                <span class="order-pill-time">${escapeHtml(o.time || '')}</span>
                <span class="order-pill-price">${Number(o.price).toFixed(2)} EGP</span>
                <button type="button" class="btn-remove-order" onclick="openCancelOrderModal('${cust.id}', '${o.id}', '${escapeAttr(o.name)}', ${Number(o.price)})" title="إلغاء واستبعاد هذا الطلب (أضيف بالخطأ)" aria-label="إلغاء الطلب">✕ إلغاء</button>
              </div>
            `).join('');
          }
        }
        if (custOrdersTotalBar) {
          if (ordersTotal > 0) {
            custOrdersTotalBar.classList.remove('hidden');
            if (custOrdersTotalVal) custOrdersTotalVal.textContent = `${ordersTotal.toFixed(2)} EGP`;
          } else {
            custOrdersTotalBar.classList.add('hidden');
          }
        }
      }

      // Show and calculate live check-out discount box
      const custCheckoutDiscountBox = document.getElementById('custCheckoutDiscountBox');
      if (custCheckoutDiscountBox) {
        custCheckoutDiscountBox.classList.remove('hidden');
        const discInput = document.getElementById('custCheckoutDiscountInput');
        if (discInput) {
          discInput.value = cust.pendingDiscount ? Number(cust.pendingDiscount) : 0;
        }
        const hintEl = document.getElementById('custCardDiscountSavedHint');
        if (hintEl) {
          if (cust.pendingDiscount > 0) {
            hintEl.textContent = `⚡ مفعل للاسكانر (${cust.pendingDiscount} ج)`;
            hintEl.style.color = '#38bdf8';
          } else {
            hintEl.textContent = '';
          }
        }
        handleCardDiscountChange();
      }
    } else {
      if (custSpaceBadge) {
        custSpaceBadge.textContent = '🔴 غير موجود بالفرع';
        custSpaceBadge.className = 'badge badge-out';
      }
      if (custCheckInStatus) {
        custCheckInStatus.textContent = '🔴 غير مسجل دخول حالياً';
        custCheckInStatus.style.color = '#9ca3af';
      }
      if (btnToggleCheckIn) {
        btnToggleCheckIn.textContent = '🟢 تسجيل دخول للمكان (Check-In)';
        btnToggleCheckIn.className = 'btn btn-primary';
      }

      if (checkInTimeBox) {
        checkInTimeBox.classList.remove('hidden');
        const defaultChip = document.querySelector('#cardTimeChips .btn-time-chip[data-offset="0"]');
        selectCardTimeChip(0, defaultChip);
        const targetRate = globalHourlyRate;
        if (checkInHourlyRate) checkInHourlyRate.value = targetRate;
        const matchingRateChip = document.querySelector(`#cardRateChips .btn-rate-chip[data-rate="${targetRate}"]`);
        selectCardRateChip(targetRate, matchingRateChip);
      }
      if (activeStayBox) activeStayBox.classList.add('hidden');
      if (activeOrdersBox) activeOrdersBox.classList.add('hidden');
      const custCheckoutDiscountBox = document.getElementById('custCheckoutDiscountBox');
      if (custCheckoutDiscountBox) {
        custCheckoutDiscountBox.classList.add('hidden');
        const discInput = document.getElementById('custCheckoutDiscountInput');
        if (discInput) discInput.value = '0';
      }
    }

    if (customerCard) customerCard.classList.remove('hidden');
  }

  function hideCustomerDetails() {
    currentCustomer = null;
    if (customerCard) customerCard.classList.add('hidden');
  }

  // 6. Search Customer & AUTO TOGGLE Check-In / Check-Out on Barcode Scan!
  async function performQrSearch(qrCode) {
    let cleanQr = qrCode.trim();
    if (!cleanQr) return;

    // Convert Arabic keyboard layout output to English QWERTY
    cleanQr = normalizeScannerInput(cleanQr);

    if (debugVal) {
      debugVal.textContent = `⚡ Hardware Scan Received: "${cleanQr}"`;
      debugVal.style.color = '#06b6d4';
    }

    setBannerState('idle', 'Searching Database...', `Querying API for Code: ${cleanQr}`);

    try {
      const response = await fetch(`/api/customers/qr/${encodeURIComponent(cleanQr)}`);
      const result = await response.json();

      if (response.ok && result.success && result.data) {
        const cust = result.data;
        const initialCheckInTime = cust.checkInTime;

        // AUTO TOGGLE logic on scan:
        // If customer is OUT -> Auto Check-In!
        // If customer is IN -> Auto Check-Out & Generate POS Receipt!
        const endpoint = cust.inSpace ? '/api/customers/check-out' : '/api/customers/check-in';

        const toggleRes = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: cust.id })
        });
        const toggleResult = await toggleRes.json();

        if (toggleResult.success && toggleResult.data) {
          const updatedCust = toggleResult.data;
          renderCustomerDetails(updatedCust);
          loadCustomerRoster();
          playAudioFeedback(true);

          if (updatedCust.inSpace) {
            const wifiNote = toggleResult.wifiCode ? ` • 📶 كود الواي فاي: ${toggleResult.wifiCode}` : '';
            setBannerState('success', `🟢 تم تسجيل دخول العميل: ${updatedCust.name}`, `وقت الدخول: ${updatedCust.checkInTime}${wifiNote} (تمت طباعة إيصال الدخول 🖨️)`);
          } else {
            setBannerState('success', `🔴 تم تسجيل مغادرة العميل: ${updatedCust.name}`, `مدة التواجد: ${toggleResult.durationText || '1 ساعة'} - تم إصدار الإيصال`);
            // Show Thermal Receipt Popup for Check-Out
            showReceiptModal(updatedCust, initialCheckInTime, toggleResult.durationText, toggleResult.hourlyRate, toggleResult.totalCost, toggleResult.timeCost, toggleResult.wifiCardsCount, toggleResult.wifiFee, toggleResult.extraCards, toggleResult.orders, toggleResult.ordersTotal);
          }
        }
      } else {
        hideCustomerDetails();
        setBannerState('error', 'Customer Not Found ✗', `No customer matches Code: "${cleanQr}"`);
        playAudioFeedback(false);
      }
    } catch (error) {
      console.error('Scan search error:', error);
      hideCustomerDetails();
      setBannerState('error', 'API Error', 'Failed to connect to backend server.');
      playAudioFeedback(false);
    }
  }

  // HTML escaping helpers to prevent unescaped content injection
  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeAttr(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/'/g, "\\'").replace(/"/g, '&quot;');
  }

  function getInitials(name) {
    if (!name) return 'MP';
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return name.slice(0, 2).toUpperCase();
  }

  const expandedMobileCardIds = new Set();

  window.toggleMobileCardDetails = function (custId, btn) {
    const details = document.getElementById(`mcardDetails_${custId}`);
    if (!details) return;
    const isHidden = details.classList.contains('hidden');
    if (isHidden) {
      details.classList.remove('hidden');
      expandedMobileCardIds.add(custId);
      if (btn) {
        btn.setAttribute('aria-expanded', 'true');
        btn.innerHTML = '<span>إغلاق ✕</span>';
      }
    } else {
      details.classList.add('hidden');
      expandedMobileCardIds.delete(custId);
      if (btn) {
        btn.setAttribute('aria-expanded', 'false');
        btn.innerHTML = '<span>المزيد ⚙️</span>';
      }
    }
  };

  // 7. Load Customer Database Roster
  async function loadCustomerRoster() {
    const tableBody = document.getElementById('rosterTableBody');
    const cardsContainer = document.getElementById('rosterCardsContainer');
    if (!tableBody && !cardsContainer) return;

    // Capture current scroll position before data refresh
    const currentScrollY = window.scrollY || document.documentElement.scrollTop || 0;

    // ONLY show loading indicator if table has never been populated yet (initial startup)
    const isInitialEmpty = (!allCustomersList || allCustomersList.length === 0) &&
      (!tableBody.children || tableBody.children.length === 0 || tableBody.querySelector('.loading-cell'));

    if (isInitialEmpty) {
      if (tableBody) {
        tableBody.innerHTML = `<tr><td colspan="10" class="loading-cell">Loading database...</td></tr>`;
      }
      if (cardsContainer) {
        cardsContainer.innerHTML = `<div class="loading-cell">Loading database...</div>`;
      }
    }

    try {
      const res = await fetch('/api/customers');
      const customers = await res.json();

      if (!customers || customers.length === 0) {
        if (tableBody) tableBody.innerHTML = `<tr><td colspan="10" class="loading-cell">No customers found in database.</td></tr>`;
        if (cardsContainer) cardsContainer.innerHTML = `<div class="loading-cell">No customers found in database.</div>`;
        return;
      }

      allCustomersList = customers;

      const checkedInCount = customers.filter(c => c.inSpace).length;
      if (occupancyText) {
        occupancyText.textContent = `في المكان: ${checkedInCount} من ${customers.length}`;
      }

      renderCustomerRoster(customers);

      if (typeof updateCustomerHistoryDropdown === 'function') {
        updateCustomerHistoryDropdown(customers);
      }

      // Preserve and restore scroll position if updating an existing roster
      if (!isInitialEmpty && (typeof currentActiveTab === 'undefined' || currentActiveTab === 'pos')) {
        window.scrollTo({ top: currentScrollY, behavior: 'instant' });
        requestAnimationFrame(() => {
          window.scrollTo({ top: currentScrollY, behavior: 'instant' });
        });
      }
    } catch (err) {
      if (tableBody) tableBody.innerHTML = `<tr><td colspan="10" class="loading-cell">Error loading database.</td></tr>`;
      if (cardsContainer) cardsContainer.innerHTML = `<div class="loading-cell">Error loading database.</div>`;
    }
  }

  function renderCustomerRoster(customersInput) {
    const tableBody = document.getElementById('rosterTableBody');
    const cardsContainer = document.getElementById('rosterCardsContainer');
    if (!tableBody && !cardsContainer) return;

    const searchInput = document.getElementById('rosterSearchInput');
    const clearBtn = document.getElementById('rosterSearchClearBtn');
    const query = (searchInput ? searchInput.value : '').trim().toLowerCase();

    if (clearBtn) {
      clearBtn.style.display = query ? 'inline-block' : 'none';
    }

    const baseList = Array.isArray(customersInput) ? customersInput : (allCustomersList || []);
    let filtered = baseList;
    if (query) {
      filtered = baseList.filter(c => {
        const idMatch = (c.id || '').toLowerCase().includes(query);
        const phoneMatch = (c.phone || '').toLowerCase().includes(query);
        const nameMatch = (c.name || '').toLowerCase().includes(query);
        return idMatch || phoneMatch || nameMatch;
      });
    }

    // Always sort active (inSpace) customers to the top
    const customers = [...filtered].sort((a, b) => (b.inSpace ? 1 : 0) - (a.inSpace ? 1 : 0));

    if (customers.length === 0) {
      const emptyMsg = query ? `لا توجد نتائج مطابقة للبحث "${escapeHtml(query)}"` : 'No customers found in database.';
      if (tableBody) tableBody.innerHTML = `<tr><td colspan="10" class="loading-cell">${emptyMsg}</td></tr>`;
      if (cardsContainer) cardsContainer.innerHTML = `<div class="loading-cell">${emptyMsg}</div>`;
      return;
    }

      function formatRosterOrderButton(orders, custId) {
        const list = Array.isArray(orders) ? orders : [];
        const count = list.length;
        const total = list.reduce((sum, o) => sum + (Number(o.price) || 0), 0);
        if (count > 0) {
          return `
            <button type="button" class="btn-order-roster has-orders" onclick="openAddOrderModal('${custId}')" title="طلبات العميل الحالية: ${count} طلبات بقيمة ${total.toFixed(2)} EGP (اضغط لإضافة طلب جديد)">
              <span class="order-roster-count">☕ طلبات (${count})</span>
              <span class="order-roster-sep">•</span>
              <span class="order-roster-total">${total.toFixed(2)} EGP</span>
            </button>
          `;
        }
        return `
          <button type="button" class="btn-order-roster" onclick="openAddOrderModal('${custId}')" title="إضافة شاي أو مشروب لحساب العميل">
            <span>☕+ إضافة طلب</span>
          </button>
        `;
      }

      function formatRosterDiscountButton(pendingDiscount, custId) {
        const val = Number(pendingDiscount) || 0;
        if (val > 0) {
          return `
            <button type="button" class="btn-discount-roster has-discount" onclick="openCustomerDiscountModal('${custId}')" title="خصم مسبق مفعل: ${val.toFixed(2)} EGP - سيُطبق تلقائياً عند مسح الباركود بالاسكانر (اضغط للتعديل أو الإلغاء)">
              <span class="disc-roster-icon">🏷️</span>
              <span class="disc-roster-label">خصم مفعل:</span>
              <strong class="disc-roster-val">${val.toFixed(2)} EGP</strong>
              <span class="disc-roster-scanner-tag">للاسكانر ⚡</span>
            </button>
          `;
        }
        return `
          <button type="button" class="btn-discount-roster" onclick="openCustomerDiscountModal('${custId}')" title="تفعيل خصم مسبق للعميل ليتم تطبيقه تلقائياً عند مسح الباركود بالاسكانر">
            <span class="disc-roster-icon">🏷️</span>
            <span>+ تفعيل خصم</span>
          </button>
        `;
      }

      // 1. Render Desktop & Tablet Table
      if (tableBody) {
        tableBody.innerHTML = customers.map(c => {
          const orders = Array.isArray(c.orders) ? c.orders : [];
          const ordersTotal = orders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);
          return `
          <tr>
            <td><span class="roster-id-badge">${c.id}</span></td>
            <td>
              <div class="roster-cust-name-wrap">
                <span class="roster-cust-name" onclick="openCustomerProfile('${c.id}')" role="button" tabindex="0" title="اضغط لفتح ملف وحساب ${escapeAttr(c.name)}">${escapeHtml(c.name)}</span>
                <button type="button" class="btn-edit-user-table" onclick="openEditUserModal('${c.id}')" title="تعديل بيانات ${escapeAttr(c.name)}">✏️</button>
              </div>
            </td>
            <td><span class="roster-phone" dir="ltr">${escapeHtml(c.phone)}</span></td>
            <td>
              <span class="badge ${c.inSpace ? 'badge-in' : 'badge-out'} roster-status-badge">
                ${c.inSpace ? '🟢 في المكان' : '🔴 بالخارج'}
              </span>
            </td>
            <td>
              ${c.inSpace ? `
                <div class="roster-checkin-cell">
                  <span class="roster-time">${c.checkInTime || '-'}</span>
                  <span class="roster-duration" data-timestamp="${c.checkInTimestamp || ''}" data-rate="${c.hourlyRate || globalHourlyRate}" data-wificount="${c.wifiCardsCount || 1}" data-orders-total="${ordersTotal}">⏱️ ${calculateLiveDuration(c.checkInTimestamp)} • ${calculateLiveCost(c.checkInTimestamp, c.hourlyRate || globalHourlyRate, c.wifiCardsCount || 1, orders)}</span>
                  <div style="display:flex; flex-wrap:wrap; gap:4px; align-items:center;">
                    ${formatRosterOrderButton(c.orders, c.id)}
                    ${formatRosterDiscountButton(c.pendingDiscount, c.id)}
                  </div>
                </div>
              ` : `<span class="roster-time-empty">${c.checkInTime || '-'}</span>`}
            </td>
            <td><span class="roster-balance-tag ${Number(c.balance) > 0 ? 'has-balance' : ''}">EGP ${c.balance}</span></td>
            <td>
              <div class="roster-actions-group">
                <button type="button" class="qr-thumb-btn edit-thumb-btn" onclick="openEditUserModal('${c.id}')" title="تعديل بيانات ${escapeAttr(c.name)}">
                  <span class="btn-icon">✏️</span><span class="btn-text">تعديل</span>
                </button>
                <button type="button" class="qr-thumb-btn" onclick="showQrModal('${escapeAttr(c.name)}', '${c.id}', '${c.qrCode}', '${c.phone}')" title="عرض الباركود">
                  <span class="btn-icon">📊</span><span class="btn-text">عرض</span>
                </button>
                <button type="button" class="qr-thumb-btn whatsapp-thumb-btn" onclick="sendWhatsappById('${c.id}')" title="إرسال الباركود واتساب">
                  <span class="btn-icon">📲</span><span class="btn-text">واتساب</span>
                </button>
                <button type="button" class="qr-thumb-btn print-thumb-btn" onclick="printBarcodeById('${c.id}')" title="طباعة الباركود">
                  <span class="btn-icon">🖨️</span><span class="btn-text">طباعة</span>
                </button>
              </div>
            </td>
            <td>
              <button type="button" class="btn-sm btn-quick-inout ${c.inSpace ? 'btn-checkout-quick' : 'btn-checkin-quick'}" onclick="quickToggleInSpace('${c.id}', ${c.inSpace})" title="${c.inSpace ? 'تسجيل خروج وإصدار إيصال' : 'تسجيل دخول العميل'}">
                <span class="quick-toggle-icon">${c.inSpace ? '🔴' : '🟢'}</span>
                <span class="quick-toggle-text">${c.inSpace ? 'تسجيل خروج' : 'تسجيل دخول'}</span>
              </button>
            </td>
            <td>
              <button type="button" class="btn-sm btn-history-table" onclick="viewCustomerHistory('${c.id}')" title="عرض السجل التاريخي والتحليلات للعميل">
                <span class="btn-icon">📜</span><span class="btn-text">سجل</span>
              </button>
            </td>
            <td>
              <button type="button" class="btn-delete btn-delete-table" onclick="deleteCustomer('${c.id}', '${escapeAttr(c.name)}', '${escapeAttr(c.phone || '')}', ${Boolean(c.inSpace)})" title="حذف ملف العميل نهائياً وإتاحة الكود">
                🗑️
              </button>
            </td>
          </tr>
        `;
        }).join('');
      }

      // 2. Render Responsive Mobile Cards Layout
      if (cardsContainer) {
        cardsContainer.innerHTML = customers.map(c => {
          const orders = Array.isArray(c.orders) ? c.orders : [];
          const ordersTotal = orders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);
          return `
          <div class="roster-mobile-card ${c.inSpace ? 'in-space' : ''}" data-cust-id="${c.id}">
            <div class="roster-mcard-header">
              <div class="roster-mcard-identity">
                <div class="roster-mcard-avatar" onclick="openCustomerProfile('${c.id}')" role="button" tabindex="0" title="عرض ملف العميل">${getInitials(c.name)}</div>
                <div class="roster-mcard-titles">
                  <div class="roster-mcard-name-row">
                    <strong class="roster-mcard-name" onclick="openCustomerProfile('${c.id}')" role="button" tabindex="0" title="عرض ملف وحساب ${escapeAttr(c.name)}">${escapeHtml(c.name)}</strong>
                    <span class="roster-id-badge">${c.id}</span>
                  </div>
                  <div class="roster-mcard-sub">
                    <a href="tel:${c.phone}" class="roster-mcard-phone" dir="ltr">📞 ${escapeHtml(c.phone)}</a>
                    <span class="roster-mcard-balance">رصيد: <strong>EGP ${c.balance}</strong></span>
                  </div>
                </div>
              </div>
              <span class="badge ${c.inSpace ? 'badge-in' : 'badge-out'} roster-mcard-status">
                ${c.inSpace ? '🟢 متواجد' : '🔴 خارج'}
              </span>
            </div>

            ${c.inSpace ? `
              <div class="roster-mcard-session">
                <div class="roster-mcard-session-info">
                  <span class="roster-mcard-checkin-time">بدء الجلسة: <strong>${c.checkInTime || '-'}</strong></span>
                  <span class="roster-duration" data-timestamp="${c.checkInTimestamp || ''}" data-rate="${c.hourlyRate || globalHourlyRate}" data-wificount="${c.wifiCardsCount || 1}" data-orders-total="${ordersTotal}">⏱️ ${calculateLiveDuration(c.checkInTimestamp)} • ${calculateLiveCost(c.checkInTimestamp, c.hourlyRate || globalHourlyRate, c.wifiCardsCount || 1, orders)}</span>
                </div>
                <div style="display:flex; flex-wrap:wrap; gap:4px; align-items:center;">
                  ${formatRosterOrderButton(c.orders, c.id)}
                  ${formatRosterDiscountButton(c.pendingDiscount, c.id)}
                </div>
              </div>
              ${orders.length > 0 ? `
                <div class="roster-mcard-orders-strip">
                  ${orders.map(o => `
                    <span class="mcard-order-pill">
                      ☕ ${escapeHtml(o.name)} (${Number(o.price).toFixed(2)}ج)
                      <button type="button" class="btn-mcard-cancel-order" onclick="openCancelOrderModal('${c.id}', '${o.id}', '${escapeAttr(o.name)}', ${Number(o.price)})" title="إلغاء هذا الطلب" aria-label="إلغاء الطلب">✕</button>
                    </span>
                  `).join('')}
                </div>
              ` : ''}
            ` : ''}

            <div class="roster-mcard-primary-actions">
              <button type="button" class="btn-sm btn-mcard-toggle ${c.inSpace ? 'btn-checkout-quick' : 'btn-checkin-quick'}" onclick="quickToggleInSpace('${c.id}', ${c.inSpace})">
                ${c.inSpace ? '🔴 تسجيل خروج وإيصال' : '🟢 تسجيل دخول للمكان'}
              </button>
              <button type="button" class="btn-sm btn-mcard-expand" onclick="toggleMobileCardDetails('${c.id}', this)" aria-expanded="false" title="خيارات إضافية للعميل">
                <span>المزيد ⚙️</span>
              </button>
            </div>

            <div class="roster-mcard-details hidden" id="mcardDetails_${c.id}">
              <div class="roster-mcard-drawer-grid">
                <button type="button" class="qr-thumb-btn edit-thumb-btn" onclick="openEditUserModal('${c.id}')">
                  ✏️ تعديل البيانات
                </button>
                <button type="button" class="qr-thumb-btn" onclick="showQrModal('${escapeAttr(c.name)}', '${c.id}', '${c.qrCode}', '${c.phone}')">
                  📊 عرض الباركود
                </button>
                <button type="button" class="qr-thumb-btn whatsapp-thumb-btn" onclick="sendWhatsappById('${c.id}')">
                  📲 إرسال واتساب
                </button>
                <button type="button" class="qr-thumb-btn print-thumb-btn" onclick="printBarcodeById('${c.id}')">
                  🖨️ طباعة الباركود
                </button>
                ${c.inSpace ? `
                  <button type="button" class="qr-thumb-btn" onclick="openCustomerDiscountModal('${c.id}')" style="color:#c084fc; border-color:rgba(168,85,247,0.35);">
                    🏷️ ${Number(c.pendingDiscount) > 0 ? `تعديل خصم (${c.pendingDiscount}ج)` : 'تفعيل خصم للاسكانر'}
                  </button>
                ` : ''}
                <button type="button" class="btn-sm btn-history" onclick="viewCustomerHistory('${c.id}')">
                  📜 سجل العميل
                </button>
                <button type="button" class="btn-delete btn-mcard-delete" onclick="deleteCustomer('${c.id}', '${escapeAttr(c.name)}', '${escapeAttr(c.phone || '')}', ${Boolean(c.inSpace)})">
                  🗑️ حذف العميل
                </button>
              </div>
            </div>
          </div>
        `;
        }).join('');

        // Restore expanded states
        expandedMobileCardIds.forEach(id => {
          const det = document.getElementById(`mcardDetails_${id}`);
          if (det) {
            det.classList.remove('hidden');
            const card = det.closest('.roster-mobile-card');
            const btn = card ? card.querySelector('.btn-mcard-expand') : null;
            if (btn) {
              btn.setAttribute('aria-expanded', 'true');
              btn.innerHTML = '<span>إغلاق ✕</span>';
            }
          }
        });
      }
  }

  window.filterCustomerRoster = function () {
    renderCustomerRoster(allCustomersList);
  };

  window.clearRosterSearch = function () {
    const searchInput = document.getElementById('rosterSearchInput');
    if (searchInput) searchInput.value = '';
    renderCustomerRoster(allCustomersList);
  };

  // 8. Toggle Check-In / Check-Out Action
  window.handleToggleCheckIn = async function () {
    if (!currentCustomer) return;
    const initialCheckInTime = currentCustomer.checkInTime;

    const endpoint = currentCustomer.inSpace ? '/api/customers/check-out' : '/api/customers/check-in';

    const payload = { id: currentCustomer.id };
    if (!currentCustomer.inSpace) {
      const timeInput = document.getElementById('customCheckInTime');
      if (timeInput && timeInput.value) {
        payload.customTime = timeInput.value;
      }
      const rateInput = document.getElementById('checkInHourlyRate');
      if (rateInput && rateInput.value) {
        payload.hourlyRate = Number(rateInput.value) || globalHourlyRate;
      }
    } else {
      const discInput = document.getElementById('custCheckoutDiscountInput');
      if (discInput && discInput.value) {
        payload.discount = Math.max(0, Number(discInput.value) || 0);
      }
    }

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await res.json();

      if (result.success && result.data) {
        const updatedCust = result.data;
        renderCustomerDetails(updatedCust);
        loadCustomerRoster();
        playAudioFeedback(true);

        if (updatedCust.inSpace) {
          setBannerState('success', 'حالة التواجد بالفرع', `تم تسجيل دخول ${updatedCust.name} (وقت الدخول: ${updatedCust.checkInTime} • السعر: ${updatedCust.hourlyRate || 25} ج/س) 🟢`);
        } else {
          const discNote = result.discount > 0 ? ` • خصم: ${result.discount}ج` : '';
          setBannerState('success', 'حالة التواجد بالفرع', `تم تسجيل مغادرة ${updatedCust.name} وطباعة الإيصال (المدة: ${result.durationText || '1 ساعة'}${discNote} • الحساب: ${result.totalCost || 0} EGP) 🔴`);
          showReceiptModal(updatedCust, initialCheckInTime, result.durationText, result.hourlyRate, result.totalCost, result.timeCost, result.wifiCardsCount, result.wifiFee, result.extraCards, result.orders, result.ordersTotal, result.discount, result.subtotal, result.checkoutSummary?.pricingBreakdown || result.pricingBreakdown, result.checkoutSummary?.invoiceNumber);
        }
      }
    } catch (err) {
      console.error('Check-in error:', err);
    }
  };

  // ==========================================================================
  // CENTRALIZED GLOBAL SCROLL & NAVIGATION STABILITY MANAGER
  // ==========================================================================
  let currentActiveTab = 'pos';

  const ScrollManager = {
    tabScrollPositions: {}, // Map of tabName -> scrollY
    modalScrollOrigin: null,
    isPopStateNavigating: false,
    isTabSwitching: false,
    activeTab: 'pos',

    init() {
      // 1. Tell browser not to automatically scroll on popstate
      if ('scrollRestoration' in history) {
        history.scrollRestoration = 'manual';
      }

      // 2. Track current window scroll for active tab
      window.addEventListener('scroll', () => {
        // Do not update tab scroll position if a modal is open or during tab switching transitions
        if (document.body.classList.contains('modal-open') || this.isTabSwitching) return;
        
        const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
        this.tabScrollPositions[currentActiveTab || this.activeTab] = scrollY;
      }, { passive: true });

      // 3. Handle Browser Back / Forward buttons (popstate)
      window.addEventListener('popstate', (e) => {
        const targetTab = (e.state && e.state.tab) || (window.location.hash ? window.location.hash.replace('#', '') : 'pos');
        this.isPopStateNavigating = true;
        if (typeof window.switchMainTab === 'function') {
          window.switchMainTab(targetTab, { skipPushState: true, isPopState: true });
        }
        this.isPopStateNavigating = false;
      });

      // 4. Initial history state setup
      const initialHash = window.location.hash ? window.location.hash.replace('#', '') : 'pos';
      const validTabs = ['pos', 'pricing', 'analytics', 'history', 'financials', 'audit', 'diagnostics', 'tools'];
      const startTab = validTabs.includes(initialHash) ? initialHash : 'pos';
      
      try {
        history.replaceState({ tab: startTab }, '', '#' + startTab);
      } catch (e) { }
      this.activeTab = startTab;
      currentActiveTab = startTab;

      // 5. Setup universal modal observer to guarantee scroll lock & restoration
      this.initModalObserver();
    },

    // Save scroll position for tab before leaving
    saveTabScroll(tabName) {
      if (!tabName) return;
      if (document.body.classList.contains('modal-open')) return;
      const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
      this.tabScrollPositions[tabName] = scrollY;
    },

    // Apply scroll policy when switching tabs
    applyTabScroll(targetTab, isPopState) {
      this.activeTab = targetTab;
      const savedY = this.tabScrollPositions[targetTab];

      if (isPopState && typeof savedY === 'number') {
        // Back/Forward navigation: restore exact previous position
        this.restoreScroll(savedY);
      } else if (typeof savedY === 'number' && savedY > 0) {
        // Returning to a tab already visited with scroll: restore position
        this.restoreScroll(savedY);
      } else {
        // Genuinely new or un-scrolled tab: scroll to top intentionally
        this.restoreScroll(0);
      }
    },

    // Instant & verified scroll restoration helper
    restoreScroll(targetY) {
      window.scrollTo({ top: targetY, behavior: 'instant' });
      requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, behavior: 'instant' });
      });
    },

    // Preserve scroll position around any async or DOM action
    async preserveAction(actionFn) {
      const currentY = window.scrollY || document.documentElement.scrollTop || 0;
      try {
        return await actionFn();
      } finally {
        this.restoreScroll(currentY);
      }
    },

    // Universal Modal Lifecycle Synchronization
    onModalStateChange() {
      const openModals = document.querySelectorAll('.modal-overlay:not(.hidden)');
      const hasOpenModal = openModals.length > 0;
      const isBodyLocked = document.body.classList.contains('modal-open');

      if (hasOpenModal && !isBodyLocked) {
        // Modal just opened: record background scroll origin
        this.modalScrollOrigin = window.scrollY || document.documentElement.scrollTop || 0;
        document.body.classList.add('modal-open');
      } else if (!hasOpenModal && isBodyLocked) {
        // All modals closed: unlock and restore background scroll origin
        document.body.classList.remove('modal-open');
        if (typeof this.modalScrollOrigin === 'number') {
          const originY = this.modalScrollOrigin;
          this.modalScrollOrigin = null;
          this.restoreScroll(originY);
        }
      }
    },

    initModalObserver() {
      // Observe changes to classes on all modal overlays
      const observer = new MutationObserver((mutations) => {
        let shouldCheck = false;
        for (const m of mutations) {
          if (m.type === 'attributes' && m.attributeName === 'class') {
            shouldCheck = true;
            break;
          }
        }
        if (shouldCheck) {
          this.onModalStateChange();
        }
      });

      // Watch all modal-overlay elements
      document.querySelectorAll('.modal-overlay').forEach(el => {
        observer.observe(el, { attributes: true, attributeFilter: ['class'] });
      });
    }
  };

  window.ScrollManager = ScrollManager;

  // Central Modal Synchronization & Viewport Scroll Lock
  function syncBodyModalLock() {
    setTimeout(() => {
      if (window.ScrollManager && typeof window.ScrollManager.onModalStateChange === 'function') {
        window.ScrollManager.onModalStateChange();
        return;
      }
      const openModal = document.querySelector('.modal-overlay:not(.hidden)');
      if (openModal) {
        document.body.classList.add('modal-open');
      } else {
        document.body.classList.remove('modal-open');
      }
    }, 10);
  }
  window.syncBodyModalLock = syncBodyModalLock;

  // Helper to normalize phone numbers for duplicate validation
  function cleanPhoneNumber(p) {
    if (!p) return '';
    let digits = String(p).replace(/\D/g, '');
    if (digits.startsWith('20') && digits.length > 10) {
      digits = digits.substring(2);
    }
    if (digits.startsWith('0')) {
      digits = digits.substring(1);
    }
    return digits;
  }
  window.cleanPhoneNumber = cleanPhoneNumber;

  // Quick Check-In Modal Handlers for Roster Table
  window.openCheckInModal = function (id) {
    const cust = (allCustomersList && allCustomersList.find(c => c.id === id)) || (currentCustomer && currentCustomer.id === id ? currentCustomer : null);
    if (!cust) return;

    modalTargetCustomerId = id;

    const modal = document.getElementById('checkInModal');
    const nameEl = document.getElementById('checkinModalCustName');
    const idEl = document.getElementById('checkinModalCustId');
    const avatarEl = document.getElementById('checkinModalCustAvatar');
    const timeInput = document.getElementById('checkinModalTime');

    if (nameEl) nameEl.textContent = cust.name;
    if (idEl) idEl.textContent = cust.id;
    if (avatarEl) {
      const initials = cust.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
      avatarEl.textContent = initials || 'MP';
    }

    // Default time input to current HH:mm
    if (timeInput) {
      timeInput.value = formatHHMM(new Date());
    }

    // Default rate input: ALWAYS default to globalHourlyRate (header rate)
    const modalRateInput = document.getElementById('checkinModalRate');
    const targetRate = globalHourlyRate;
    if (modalRateInput) {
      modalRateInput.value = targetRate;
    }
    const rateChips = document.getElementById('modalRateChips');
    if (rateChips) {
      rateChips.querySelectorAll('.btn-rate-chip').forEach(c => c.classList.remove('active'));
      const activeRateChip = rateChips.querySelector(`.btn-rate-chip[data-rate="${targetRate}"]`);
      if (activeRateChip) activeRateChip.classList.add('active');
    }

    // Reset chips to '0'
    const chipsContainer = document.getElementById('modalTimeChips');
    if (chipsContainer) {
      chipsContainer.querySelectorAll('.btn-time-chip').forEach(c => c.classList.remove('active'));
      const zeroChip = chipsContainer.querySelector('.btn-time-chip[data-offset="0"]');
      if (zeroChip) zeroChip.classList.add('active');
    }

    if (modal) modal.classList.remove('hidden');
    syncBodyModalLock();
  };

  window.closeCheckInModal = function () {
    const modal = document.getElementById('checkInModal');
    if (modal) modal.classList.add('hidden');
    modalTargetCustomerId = null;
    syncBodyModalLock();
    ensureInputFocus();
  };

  window.confirmModalCheckIn = async function () {
    if (!modalTargetCustomerId) return;
    const btn = document.getElementById('btnConfirmCheckIn');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ جاري تسجيل الدخول...';
    }

    const timeInput = document.getElementById('checkinModalTime');
    const customTime = timeInput ? timeInput.value : '';
    const rateInput = document.getElementById('checkinModalRate');
    const hourlyRate = rateInput ? (Number(rateInput.value) || globalHourlyRate) : globalHourlyRate;

    try {
      const res = await fetch('/api/customers/check-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: modalTargetCustomerId, customTime, hourlyRate })
      });
      const result = await res.json();

      if (result.success && result.data) {
        closeCheckInModal();
        playAudioFeedback(true);
        loadCustomerRoster();
        if (currentCustomer && currentCustomer.id === modalTargetCustomerId) {
          renderCustomerDetails(result.data);
        }
        const wifiNote = result.wifiCode ? ` • 📶 كود الواي فاي: ${result.wifiCode}` : '';
        setBannerState('success', 'حالة التواجد بالفرع', `تم تسجيل دخول ${result.data.name} (وقت الدخول: ${result.data.checkInTime}${wifiNote}) 🟢`);
      } else {
        alert(result.message || 'فشل في تسجيل الدخول');
        playAudioFeedback(false);
      }
    } catch (err) {
      console.error('Modal check-in error:', err);
      alert('حدث خطأ في الاتصال بالسيرفر أثناء تسجيل الدخول: ' + err.message);
      playAudioFeedback(false);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
    }
  };

  // Quick Check-Out Modal Handlers for Roster Table & Customer Card
  let checkoutModalCustomer = null;
  let checkoutModalSubtotal = 0;

  window.openCheckOutModal = function (id) {
    const cust = (allCustomersList && allCustomersList.find(c => c.id === id)) ||
      (currentCustomer && currentCustomer.id === id ? currentCustomer : null);

    if (!cust) return;
    checkoutModalCustomer = cust;

    const modal = document.getElementById('checkOutModal');
    const avatar = document.getElementById('checkoutModalCustAvatar');
    const nameEl = document.getElementById('checkoutModalCustName');
    const idEl = document.getElementById('checkoutModalCustId');
    const timeEl = document.getElementById('checkoutModalCheckInTime');
    const durationEl = document.getElementById('checkoutModalDuration');
    const timeCostEl = document.getElementById('checkoutModalTimeCost');
    const wifiRow = document.getElementById('checkoutModalWifiRow');
    const wifiLabel = document.getElementById('checkoutModalWifiLabel');
    const wifiFeeEl = document.getElementById('checkoutModalWifiFee');
    const ordersRow = document.getElementById('checkoutModalOrdersRow');
    const ordersLabel = document.getElementById('checkoutModalOrdersLabel');
    const ordersFeeEl = document.getElementById('checkoutModalOrdersFee');
    const subtotalEl = document.getElementById('checkoutModalSubtotal');
    const discInput = document.getElementById('checkoutModalDiscountInput');

    if (avatar) avatar.textContent = cust.name.slice(0, 2).toUpperCase();
    if (nameEl) nameEl.textContent = cust.name;
    if (idEl) idEl.textContent = cust.id;
    if (timeEl) timeEl.textContent = `دخول: ${cust.checkInTime || 'الآن'}`;

    const rate = Number(cust.hourlyRate) || globalHourlyRate;
    const totalCards = Math.max(1, Number(cust.wifiCardsCount) || 1);
    const extraCards = Math.max(0, totalCards - 1);
    const wifiFee = extraCards * 5;
    const orders = Array.isArray(cust.orders) ? cust.orders : [];
    const ordersTotal = orders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);

    let durationText = '0 دقيقة';
    let timeCost = rate;
    if (cust.checkInTimestamp) {
      durationText = calculateLiveDuration(cust.checkInTimestamp);
      const checkInDate = new Date(cust.checkInTimestamp);
      if (!isNaN(checkInDate.getTime())) {
        const diffMs = Math.max(0, Date.now() - checkInDate.getTime());
        const totalMinutes = Math.max(1, Math.floor(diffMs / 60000));
        timeCost = calculateClientProgressiveCost(totalMinutes, window.currentActivePricingVersion, rate);
      }
    }

    checkoutModalSubtotal = Math.round((timeCost + wifiFee + ordersTotal) * 10) / 10;

    if (durationEl) durationEl.textContent = durationText;
    if (timeCostEl) timeCostEl.textContent = `${timeCost.toFixed(2)} EGP (${rate} ج/س)`;

    if (wifiRow) {
      if (extraCards > 0) {
        wifiRow.style.display = 'flex';
        if (wifiLabel) wifiLabel.textContent = `كروت إضافية (${extraCards} كارت):`;
        if (wifiFeeEl) wifiFeeEl.textContent = `+ ${wifiFee.toFixed(2)} EGP`;
      } else {
        wifiRow.style.display = 'flex';
        if (wifiLabel) wifiLabel.textContent = 'كارت الدخول (2GB):';
        if (wifiFeeEl) wifiFeeEl.textContent = 'مجاني (Free)';
      }
    }

    if (ordersRow) {
      if (ordersTotal > 0) {
        ordersRow.style.display = 'flex';
        if (ordersLabel) ordersLabel.textContent = `طلبات ومشروبات (${orders.length}):`;
        if (ordersFeeEl) ordersFeeEl.textContent = `+ ${ordersTotal.toFixed(2)} EGP`;
      } else {
        ordersRow.style.display = 'none';
      }
    }

    if (subtotalEl) subtotalEl.textContent = `${checkoutModalSubtotal.toFixed(2)} EGP`;

    // Check if customer card has a discount already entered
    const cardDiscInput = document.getElementById('custCheckoutDiscountInput');
    const existingDisc = (currentCustomer && currentCustomer.id === id && cardDiscInput && Number(cardDiscInput.value) > 0)
      ? Number(cardDiscInput.value) || 0
      : (cust.pendingDiscount ? Number(cust.pendingDiscount) : 0);
    if (discInput) discInput.value = existingDisc;

    handleModalDiscountChange();

    if (typeof window.selectCheckoutPaymentMethod === 'function') {
      window.selectCheckoutPaymentMethod('cash');
    }
    const refInput = document.getElementById('checkoutRefNumberInput');
    if (refInput) refInput.value = '';

    if (modal) modal.classList.remove('hidden');
    syncBodyModalLock();
  };

  window.closeCheckOutModal = function () {
    const modal = document.getElementById('checkOutModal');
    if (modal) modal.classList.add('hidden');
    checkoutModalCustomer = null;
    syncBodyModalLock();
    ensureInputFocus();
  };

  // Dedicated Pre-Checkout Discount Modal Handlers (تفعيل خصم مسبق للعميل ليطبق بالاسكانر)
  let discountModalCustomer = null;
  let discountModalEstimatedSubtotal = 0;

  window.openCustomerDiscountModal = function (id) {
    const cust = (allCustomersList && allCustomersList.find(c => c.id === id)) ||
      (currentCustomer && currentCustomer.id === id ? currentCustomer : null);

    if (!cust) return;
    if (!cust.inSpace) {
      alert('العميل غير متواجد داخل المكان لتفعيل خصم مسبق');
      return;
    }
    discountModalCustomer = cust;

    const modal = document.getElementById('customerDiscountModal');
    const avatar = document.getElementById('custDiscountModalAvatar');
    const nameEl = document.getElementById('custDiscountModalName');
    const idEl = document.getElementById('custDiscountModalId');
    const timeEl = document.getElementById('custDiscountModalCheckInTime');
    const durationEl = document.getElementById('custDiscountModalDuration');
    const timeCostEl = document.getElementById('custDiscountModalTimeCost');
    const ordersRow = document.getElementById('custDiscountModalOrdersRow');
    const ordersLabel = document.getElementById('custDiscountModalOrdersLabel');
    const ordersFeeEl = document.getElementById('custDiscountModalOrdersFee');
    const subtotalEl = document.getElementById('custDiscountModalSubtotal');
    const discInput = document.getElementById('custDiscountModalInput');
    const reasonInput = document.getElementById('custDiscountModalReason');

    if (avatar) avatar.textContent = cust.name.slice(0, 2).toUpperCase();
    if (nameEl) nameEl.textContent = cust.name;
    if (idEl) idEl.textContent = cust.id;
    if (timeEl) timeEl.textContent = `دخول: ${cust.checkInTime || 'الآن'}`;

    const rate = Number(cust.hourlyRate) || globalHourlyRate;
    const totalCards = Math.max(1, Number(cust.wifiCardsCount) || 1);
    const extraCards = Math.max(0, totalCards - 1);
    const wifiFee = extraCards * 5;
    const orders = Array.isArray(cust.orders) ? cust.orders : [];
    const ordersTotal = orders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);

    let durationText = '0 دقيقة';
    let timeCost = rate;
    if (cust.checkInTimestamp) {
      durationText = calculateLiveDuration(cust.checkInTimestamp);
      const checkInDate = new Date(cust.checkInTimestamp);
      if (!isNaN(checkInDate.getTime())) {
        const diffMs = Math.max(0, Date.now() - checkInDate.getTime());
        const totalMinutes = Math.max(1, Math.floor(diffMs / 60000));
        timeCost = calculateClientProgressiveCost(totalMinutes, window.currentActivePricingVersion, rate);
      }
    }

    discountModalEstimatedSubtotal = Math.round((timeCost + wifiFee + ordersTotal) * 10) / 10;

    if (durationEl) durationEl.textContent = durationText;
    if (timeCostEl) timeCostEl.textContent = `${timeCost.toFixed(2)} EGP (${rate} ج/س)`;

    if (ordersRow) {
      if (ordersTotal > 0) {
        ordersRow.style.display = 'flex';
        if (ordersLabel) ordersLabel.textContent = `طلبات ومشروبات (${orders.length}):`;
        if (ordersFeeEl) ordersFeeEl.textContent = `+ ${ordersTotal.toFixed(2)} EGP`;
      } else {
        ordersRow.style.display = 'none';
      }
    }

    if (subtotalEl) subtotalEl.textContent = `${discountModalEstimatedSubtotal.toFixed(2)} EGP`;

    const currentDisc = Number(cust.pendingDiscount) || 0;
    if (discInput) discInput.value = currentDisc;
    if (reasonInput) reasonInput.value = cust.pendingDiscountReason || '';

    handleDiscountModalInputChange();

    if (modal) modal.classList.remove('hidden');
    syncBodyModalLock();
  };

  window.closeCustomerDiscountModal = function () {
    const modal = document.getElementById('customerDiscountModal');
    if (modal) modal.classList.add('hidden');
    discountModalCustomer = null;
    syncBodyModalLock();
    ensureInputFocus();
  };

  window.handleDiscountModalInputChange = function () {
    const discInput = document.getElementById('custDiscountModalInput');
    const discount = discInput ? Math.max(0, Number(discInput.value) || 0) : 0;
    const netTotal = Math.max(0, Math.round((discountModalEstimatedSubtotal - discount) * 10) / 10);

    const netTotalEl = document.getElementById('custDiscountModalNetTotal');
    const badgeEl = document.getElementById('custDiscountModalBadge');

    if (netTotalEl) netTotalEl.textContent = `${netTotal.toFixed(2)} EGP`;
    if (badgeEl) {
      if (discount === 0) {
        badgeEl.textContent = 'بدون خصم (0 ج)';
        badgeEl.style.color = '#fbbf24';
      } else if (netTotal === 0 && discountModalEstimatedSubtotal > 0) {
        badgeEl.textContent = '🎁 مجاني بالكامل (100%)';
        badgeEl.style.color = '#34d399';
      } else {
        badgeEl.textContent = `خصم ${discount.toFixed(2)} ج`;
        badgeEl.style.color = '#f87171';
      }
    }

    const container = document.getElementById('custDiscountModalChips');
    if (container) {
      container.querySelectorAll('.btn-discount-chip').forEach(c => {
        const d = c.getAttribute('data-discount');
        if (d === 'free') {
          if (discount >= discountModalEstimatedSubtotal && discountModalEstimatedSubtotal > 0) c.classList.add('active');
          else c.classList.remove('active');
        } else {
          if (Number(d) === discount) c.classList.add('active');
          else c.classList.remove('active');
        }
      });
    }
  };

  window.setDiscountModalVal = function (val, btn) {
    const discInput = document.getElementById('custDiscountModalInput');
    if (!discInput) return;

    if (val === 'free') {
      discInput.value = discountModalEstimatedSubtotal;
    } else {
      discInput.value = Number(val) || 0;
    }
    handleDiscountModalInputChange();
  };

  window.saveCustomerDiscountModal = async function () {
    if (!discountModalCustomer) return;
    const custId = discountModalCustomer.id;
    const discInput = document.getElementById('custDiscountModalInput');
    const reasonInput = document.getElementById('custDiscountModalReason');
    const discount = discInput ? Math.max(0, Number(discInput.value) || 0) : 0;
    const reason = reasonInput ? reasonInput.value.trim() : '';

    const btnSave = document.getElementById('btnSaveCustomerDiscountModal');
    if (btnSave) {
      btnSave.disabled = true;
      btnSave.textContent = 'جاري الحفظ...';
    }

    try {
      const res = await fetch(`/api/customers/${custId}/discount`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ discount, reason })
      });
      const result = await res.json();
      if (result.success) {
        closeCustomerDiscountModal();
        loadCustomerRoster();
        playAudioFeedback(true);
        if (currentCustomer && currentCustomer.id === custId) {
          currentCustomer.pendingDiscount = discount;
          currentCustomer.pendingDiscountReason = reason;
          const cardDiscInput = document.getElementById('custCheckoutDiscountInput');
          if (cardDiscInput) cardDiscInput.value = discount;
          handleCardDiscountChange();
        }
        setBannerState('success', `🏷️ ${result.message}`, discount > 0 ? `سيتم تطبيق خصم ${discount} EGP تلقائياً عند مسح الباركود بالاسكانر` : 'تم إزالة الخصم المسبق');
      } else {
        alert(result.message || 'فشل حفظ الخصم المسبق');
      }
    } catch (err) {
      console.error('Error saving pending discount:', err);
      alert('حدث خطأ أثناء حفظ الخصم المسبق');
    } finally {
      if (btnSave) {
        btnSave.disabled = false;
        btnSave.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg> 💾 حفظ وتفعيل الخصم للاسكانر`;
      }
    }
  };

  window.handleModalDiscountChange = function () {
    const discInput = document.getElementById('checkoutModalDiscountInput');
    const discount = discInput ? Math.max(0, Number(discInput.value) || 0) : 0;
    const netTotal = Math.max(0, Math.round((checkoutModalSubtotal - discount) * 10) / 10);

    const netTotalEl = document.getElementById('checkoutModalNetTotal');
    const badgeEl = document.getElementById('checkoutModalDiscountBadge');

    if (netTotalEl) netTotalEl.textContent = `${netTotal.toFixed(2)} EGP`;
    if (badgeEl) {
      if (discount === 0) {
        badgeEl.textContent = 'بدون خصم (0 ج)';
        badgeEl.style.color = '#fbbf24';
      } else if (netTotal === 0 && checkoutModalSubtotal > 0) {
        badgeEl.textContent = '🎁 مجاني بالكامل (100%)';
        badgeEl.style.color = '#34d399';
      } else {
        badgeEl.textContent = `خصم ${discount.toFixed(2)} ج`;
        badgeEl.style.color = '#f87171';
      }
    }

    const container = document.getElementById('checkoutModalDiscountChips');
    if (container) {
      container.querySelectorAll('.btn-discount-chip').forEach(c => {
        const d = c.getAttribute('data-discount');
        if (d === 'free') {
          if (discount >= checkoutModalSubtotal && checkoutModalSubtotal > 0) c.classList.add('active');
          else c.classList.remove('active');
        } else {
          if (Number(d) === discount) c.classList.add('active');
          else c.classList.remove('active');
        }
      });
    }
  };

  window.selectModalDiscountChip = function (val, btn) {
    const discInput = document.getElementById('checkoutModalDiscountInput');
    if (!discInput) return;

    if (val === 'free') {
      discInput.value = checkoutModalSubtotal;
    } else {
      discInput.value = Number(val) || 0;
    }
    handleModalDiscountChange();
  };

  window.selectCheckoutPaymentMethod = function (method) {
    const hiddenInput = document.getElementById('checkoutPaymentMethodInput');
    if (hiddenInput) hiddenInput.value = method;

    const badge = document.getElementById('checkoutPaymentBadge');
    const refWrap = document.getElementById('checkoutRefNumberWrap');

    const labels = {
      cash: '💵 كاش (الخزنة النقدية)',
      instapay: '⚡ إنستا باي (تحويل بنكي IPN)',
      bank_transfer: '🏛️ تحويل بنكي (Bank Transfer)',
      vodafone_cash: '📱 فودافون كاش / محفظة',
      card: '💳 بطاقة بنكية (POS)',
      unpaid: '⏳ آجل (تسجيل كفاتورة غير مسددة)'
    };
    if (badge) badge.textContent = labels[method] || method;

    ['chkBtnCash', 'chkBtnInstapay', 'chkBtnBank', 'chkBtnOther', 'chkBtnUnpaid'].forEach(btnId => {
      const b = document.getElementById(btnId);
      if (!b) return;
      const isTarget = (btnId === 'chkBtnCash' && method === 'cash') ||
                       (btnId === 'chkBtnInstapay' && method === 'instapay') ||
                       (btnId === 'chkBtnBank' && method === 'bank_transfer') ||
                       (btnId === 'chkBtnOther' && method === 'vodafone_cash') ||
                       (btnId === 'chkBtnUnpaid' && method === 'unpaid');
      b.classList.toggle('active', isTarget);
    });

    if (refWrap) {
      if (method === 'instapay' || method === 'vodafone_cash' || method === 'bank_transfer' || method === 'card') {
        refWrap.classList.remove('hidden');
      } else {
        refWrap.classList.add('hidden');
      }
    }
  };

  window.confirmModalCheckOut = async function () {
    if (!checkoutModalCustomer) return;
    const btn = document.getElementById('btnConfirmCheckOut');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ جاري تسجيل الخروج...';
    }

    const custId = checkoutModalCustomer.id;
    const discInput = document.getElementById('checkoutModalDiscountInput');
    const discount = discInput ? Math.max(0, Number(discInput.value) || 0) : 0;
    const pmMethod = document.getElementById('checkoutPaymentMethodInput')?.value || 'cash';
    const refNum = document.getElementById('checkoutRefNumberInput')?.value?.trim() || null;

    try {
      const res = await fetch('/api/customers/check-out', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: custId, discount, paymentMethod: pmMethod, referenceNumber: refNum })
      });
      const result = await res.json();

      if (result.success && result.data) {
        closeCheckOutModal();
        playAudioFeedback(true);
        loadCustomerRoster();
        if (currentCustomer && currentCustomer.id === custId) {
          renderCustomerDetails(result.data);
        }
        const discNote = result.discount > 0 ? ` • خصم: ${result.discount}ج` : '';
        setBannerState('success', 'حالة التواجد بالفرع', `تم تسجيل مغادرة ${result.data.name} وطباعة الإيصال (المدة: ${result.durationText || '1 ساعة'}${discNote} • الحساب: ${result.totalCost || 0} EGP) 🔴`);
        showReceiptModal(result.data, result.checkInTime, result.durationText, result.hourlyRate, result.totalCost, result.timeCost, result.wifiCardsCount, result.wifiFee, result.extraCards, result.orders, result.ordersTotal, result.discount, result.subtotal, result.checkoutSummary?.pricingBreakdown || result.pricingBreakdown, result.checkoutSummary?.invoiceNumber);
      } else {
        alert(result.message || 'فشل في تسجيل الخروج');
        playAudioFeedback(false);
      }
    } catch (err) {
      console.error('Modal check-out error:', err);
      alert('حدث خطأ في الاتصال بالسيرفر أثناء تسجيل الخروج: ' + err.message);
      playAudioFeedback(false);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
    }
  };

  window.quickToggleInSpace = async function (id, currentInSpace) {
    if (!currentInSpace) {
      // Open Quick Check-In Modal with Time Selection
      openCheckInModal(id);
      return;
    }

    // Open Quick Check-Out Modal with Discount and Breakdown
    openCheckOutModal(id);
  };

  // ===== ADD USER MODAL LOGIC =====
  let lastAddedCustomer = null;

  window.openAddUserModal = function () {
    const modal = document.getElementById('addUserModal');
    const form = document.getElementById('addUserForm');
    const result = document.getElementById('addUserResult');

    if (form) form.classList.remove('hidden');
    if (result) result.classList.add('hidden');

    // Reset form
    document.getElementById('newUserName').value = '';
    document.getElementById('newUserPhone').value = '';
    document.getElementById('newUserEmail').value = '';
    document.getElementById('newUserBalance').value = '0';

    if (modal) modal.classList.remove('hidden');
    syncBodyModalLock();

    // Focus on name input after a short delay
    setTimeout(() => {
      const el = document.getElementById('newUserName');
      if (el) el.focus({ preventScroll: true });
    }, 100);
  };

  window.closeAddUserModal = function () {
    const modal = document.getElementById('addUserModal');
    if (modal) modal.classList.add('hidden');
    const hint = document.getElementById('addPhoneDuplicateHint');
    if (hint) hint.classList.add('hidden');
    syncBodyModalLock();
    ensureInputFocus();
  };

  window.checkAddPhoneDuplicate = function (val) {
    const hint = document.getElementById('addPhoneDuplicateHint');
    if (!hint) return;
    const norm = cleanPhoneNumber(val);
    if (norm.length >= 8 && allCustomersList) {
      const dup = allCustomersList.find(c => cleanPhoneNumber(c.phone) === norm);
      if (dup) {
        hint.classList.remove('hidden');
        hint.textContent = `⚠️ هذا الرقم مسجل بالفعل للعميل "${dup.name}" (${dup.id})!`;
        return;
      }
    }
    hint.classList.add('hidden');
  };

  // ===== EDIT USER MODAL LOGIC =====
  window.openEditUserModal = function (id) {
    const cust = (allCustomersList && allCustomersList.find(c => c.id === id)) || (currentCustomer && currentCustomer.id === id ? currentCustomer : null);
    if (!cust) return;

    const modal = document.getElementById('editUserModal');
    if (!modal) return;

    const idInput = document.getElementById('editUserId');
    if (idInput) idInput.value = cust.id;

    const badgeId = document.getElementById('editUserBadgeId');
    if (badgeId) badgeId.textContent = cust.id;

    const nameInput = document.getElementById('editUserName');
    if (nameInput) nameInput.value = cust.name;

    const phoneInput = document.getElementById('editUserPhone');
    if (phoneInput) phoneInput.value = cust.phone;

    const emailInput = document.getElementById('editUserEmail');
    if (emailInput) emailInput.value = cust.email || '';

    const rateInput = document.getElementById('editUserRate');
    if (rateInput) rateInput.value = cust.hourlyRate || globalHourlyRate;

    const balanceInput = document.getElementById('editUserBalance');
    if (balanceInput) balanceInput.value = cust.balance !== undefined ? cust.balance : 0;

    const spaceStatus = document.getElementById('editUserSpaceStatus');
    if (spaceStatus) {
      spaceStatus.className = `badge ${cust.inSpace ? 'badge-in' : 'badge-out'}`;
      spaceStatus.textContent = cust.inSpace ? '🟢 في المكان' : '🔴 خارج المكان';
    }

    const dupHint = document.getElementById('editPhoneDuplicateHint');
    if (dupHint) dupHint.classList.add('hidden');

    modal.classList.remove('hidden');
    syncBodyModalLock();

    setTimeout(() => {
      if (nameInput) nameInput.focus({ preventScroll: true });
    }, 100);
  };

  window.openEditCurrentCustomer = function () {
    if (!currentCustomer) {
      alert('يرجى اختيار أو مسح عميل أولاً');
      return;
    }
    window.openEditUserModal(currentCustomer.id);
  };

  window.closeEditUserModal = function () {
    const modal = document.getElementById('editUserModal');
    if (modal) modal.classList.add('hidden');
    const hint = document.getElementById('editPhoneDuplicateHint');
    if (hint) hint.classList.add('hidden');
    syncBodyModalLock();
    ensureInputFocus();
  };

  window.checkEditPhoneDuplicate = function (val) {
    const hint = document.getElementById('editPhoneDuplicateHint');
    if (!hint) return;
    const currentId = document.getElementById('editUserId')?.value;
    const norm = cleanPhoneNumber(val);
    if (norm.length >= 8 && allCustomersList) {
      const dup = allCustomersList.find(c => c.id !== currentId && cleanPhoneNumber(c.phone) === norm);
      if (dup) {
        hint.classList.remove('hidden');
        hint.textContent = `⚠️ هذا الرقم مسجل لعميل آخر: "${dup.name}" (${dup.id})!`;
        return;
      }
    }
    hint.classList.add('hidden');
  };

  window.submitEditUser = async function (e) {
    e.preventDefault();

    const id = document.getElementById('editUserId').value;
    const name = document.getElementById('editUserName').value.trim();
    const phone = document.getElementById('editUserPhone').value.trim();
    const email = document.getElementById('editUserEmail').value.trim();
    const hourlyRate = document.getElementById('editUserRate').value;
    const balance = document.getElementById('editUserBalance').value;

    if (!id || !name || !phone) {
      alert('الاسم ورقم الهاتف مطلوبين');
      return;
    }

    // Client-side duplicate check
    const norm = cleanPhoneNumber(phone);
    if (allCustomersList) {
      const dup = allCustomersList.find(c => c.id !== id && cleanPhoneNumber(c.phone) === norm);
      if (dup) {
        alert(`⚠️ لا يمكن تكرار رقم الهاتف!\n\nرقم الهاتف (${phone}) مسجل بالفعل لعميل آخر: "${dup.name}" (${dup.id}).`);
        const hint = document.getElementById('editPhoneDuplicateHint');
        if (hint) hint.classList.remove('hidden');
        return;
      }
    }

    const btnSubmit = document.getElementById('btnSubmitEditUser');
    if (btnSubmit) {
      btnSubmit.disabled = true;
      btnSubmit.textContent = '⏳ جاري الحفظ...';
    }

    try {
      const res = await fetch(`/api/customers/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          phone,
          email,
          hourlyRate: Number(hourlyRate) || 25,
          balance: Number(balance) || 0
        })
      });

      const result = await res.json();

      if (result.success && result.data) {
        closeEditUserModal();
        playAudioFeedback(true);
        loadCustomerRoster();

        // Update active card if viewing this customer
        if (currentCustomer && currentCustomer.id === id) {
          renderCustomerDetails(result.data);
        }

        setBannerState('success', `✏️ تم تحديث بيانات ${result.data.name}`, `تم حفظ الاسم ورقم الهاتف بنجاح!`);
      } else {
        alert(result.message || 'فشل في تحديث بيانات العميل');
        playAudioFeedback(false);
      }
    } catch (err) {
      console.error('Edit user error:', err);
      alert('خطأ في الاتصال بالسيرفر: ' + err.message);
      playAudioFeedback(false);
    } finally {
      if (btnSubmit) {
        btnSubmit.disabled = false;
        btnSubmit.innerHTML = `💾 حفظ التعديلات`;
      }
    }
  };

  window.submitAddUser = async function (e) {
    e.preventDefault();

    const name = document.getElementById('newUserName').value.trim();
    const phone = document.getElementById('newUserPhone').value.trim();
    const email = document.getElementById('newUserEmail').value.trim();
    const balance = document.getElementById('newUserBalance').value;

    if (!name || !phone) return;

    // Client-side duplicate check
    const normPhone = cleanPhoneNumber(phone);
    if (allCustomersList) {
      const dup = allCustomersList.find(c => cleanPhoneNumber(c.phone) === normPhone);
      if (dup) {
        alert(`⚠️ لا يمكن إضافة نفس الرقم مرتين!\n\nرقم الهاتف (${phone}) مسجل بالفعل للعميل "${dup.name}" (كود: ${dup.id}).`);
        const hint = document.getElementById('addPhoneDuplicateHint');
        if (hint) hint.classList.remove('hidden');
        return;
      }
    }

    const btnSubmit = document.getElementById('btnSubmitUser');
    if (btnSubmit) {
      btnSubmit.disabled = true;
      btnSubmit.textContent = '⏳ جاري الإضافة...';
    }

    try {
      const res = await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, phone, email, balance: Number(balance) || 0 })
      });

      const result = await res.json();

      if (result.success && result.data) {
        lastAddedCustomer = result.data;

        // Show success result with barcode
        const form = document.getElementById('addUserForm');
        const resultDiv = document.getElementById('addUserResult');

        if (form) form.classList.add('hidden');
        if (resultDiv) resultDiv.classList.remove('hidden');

        document.getElementById('resultUserName').textContent = `✅ تم إضافة ${result.data.name} بنجاح!`;
        document.getElementById('resultUserId').textContent = result.data.id;
        document.getElementById('resultQrCode').textContent = result.data.qrCode;

        // Display WhatsApp Status
        const whatsappStatusEl = document.getElementById('addUserWhatsappStatus');
        if (whatsappStatusEl) {
          whatsappStatusEl.className = 'result-whatsapp-status';
          if (result.whatsapp && result.whatsapp.success) {
            whatsappStatusEl.classList.add('success');
            whatsappStatusEl.innerHTML = `📲 <strong>تم إرسال الباركود عبر واتساب!</strong> إلى رقم (${result.data.phone})`;
          } else {
            whatsappStatusEl.classList.add('error');
            whatsappStatusEl.innerHTML = `⚠️ <strong>تنبيه واتساب:</strong> ${result.whatsapp?.message || 'لم يتم الإرسال، يمكنك الضغط على إعادة الإرسال أدناه'}`;
          }
        }

        // Generate barcode
        try {
          if (window.JsBarcode) {
            JsBarcode("#resultBarcodeSvg", result.data.qrCode, {
              format: "CODE128",
              width: 2.2,
              height: 80,
              displayValue: true,
              fontSize: 16,
              fontOptions: "bold",
              font: "monospace",
              lineColor: "#000000",
              background: "#ffffff",
              margin: 10
            });
          }
        } catch (err) {
          console.error("Barcode generation error:", err);
        }

        playAudioFeedback(true);
        loadCustomerRoster();
        setBannerState('success', `✅ تم إضافة عميل جديد: ${result.data.name}`, `الكود: ${result.data.id} | الباركود: ${result.data.qrCode}`);
      } else {
        alert(result.message || 'فشل في إضافة العميل');
        playAudioFeedback(false);
      }
    } catch (err) {
      console.error('Add user error:', err);
      alert('خطأ في الاتصال بالسيرفر');
      playAudioFeedback(false);
    } finally {
      if (btnSubmit) {
        btnSubmit.disabled = false;
        btnSubmit.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg> إضافة وتوليد الباركود`;
      }
    }
  };

  // Re-send WhatsApp Barcode from Add User Result Modal
  window.resendResultCustomerWhatsapp = async function () {
    if (!lastAddedCustomer) return;
    const whatsappStatusEl = document.getElementById('addUserWhatsappStatus');
    const btnResend = document.getElementById('btnResendUserWhatsapp');

    if (btnResend) {
      btnResend.disabled = true;
      btnResend.textContent = '⏳ جاري الإرسال...';
    }
    if (whatsappStatusEl) {
      whatsappStatusEl.className = 'result-whatsapp-status loading';
      whatsappStatusEl.innerHTML = `⏳ جاري إرسال الباركود عبر واتساب إلى ${lastAddedCustomer.phone}...`;
    }

    try {
      const res = await fetch(`/api/customers/${lastAddedCustomer.id}/send-whatsapp`, {
        method: 'POST'
      });
      const data = await res.json();

      if (whatsappStatusEl) {
        whatsappStatusEl.className = 'result-whatsapp-status ' + (data.success ? 'success' : 'error');
        whatsappStatusEl.innerHTML = data.success
          ? `📲 <strong>تم الإرسال بنجاح!</strong> تم إرسال الباركود لرقم ${lastAddedCustomer.phone}`
          : `⚠️ <strong>فشل الإرسال:</strong> ${data.message || 'تأكد من تشغيل خدمة الواتساب'}`;
      }
      if (data.success) {
        playAudioFeedback(true);
      }
    } catch (err) {
      if (whatsappStatusEl) {
        whatsappStatusEl.className = 'result-whatsapp-status error';
        whatsappStatusEl.innerHTML = `❌ خطأ في الاتصال: ${err.message}`;
      }
    } finally {
      if (btnResend) {
        btnResend.disabled = false;
        btnResend.textContent = '📲 إعادة إرسال عبر واتساب';
      }
    }
  };

  // Send WhatsApp for Active Selected Customer in Card
  window.sendActiveCustomerWhatsapp = async function () {
    if (!currentCustomer) {
      alert('يرجى اختيار أو مسح عميل أولاً');
      return;
    }
    const btn = document.getElementById('btnSendWhatsappCard');
    const originalText = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '⏳ جاري الإرسال...';
    }

    try {
      const res = await fetch(`/api/customers/${currentCustomer.id}/send-whatsapp`, {
        method: 'POST'
      });
      const data = await res.json();
      if (data.success) {
        setBannerState('success', '📲 تم إرسال الواتساب', `تم إرسال كود العميل والباركود إلى ${currentCustomer.name} (${currentCustomer.phone})`);
        playAudioFeedback(true);
      } else {
        alert(data.message || 'فشل في إرسال الواتساب');
      }
    } catch (err) {
      alert('خطأ في الاتصال بالسيرفر: ' + err.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalText;
      }
    }
  };

  // Send WhatsApp by Customer ID from Roster Table
  window.sendWhatsappById = async function (id) {
    const cust = (allCustomersList && allCustomersList.find(c => c.id === id));
    const name = cust ? cust.name : id;
    const phone = cust ? cust.phone : '';

    setBannerState('idle', '⏳ جاري الإرسال...', `جاري إرسال الباركود عبر واتساب إلى ${name}...`);

    try {
      const res = await fetch(`/api/customers/${id}/send-whatsapp`, {
        method: 'POST'
      });
      const data = await res.json();
      if (data.success) {
        setBannerState('success', '📲 تم الإرسال عبر واتساب', `تم إرسال الباركود بنجاح إلى ${name} (${phone})`);
        playAudioFeedback(true);
      } else {
        setBannerState('error', 'فشل إرسال واتساب', data.message || 'تأكد من تشغيل خدمة الواتساب');
        playAudioFeedback(false);
      }
    } catch (err) {
      setBannerState('error', 'خطأ في الاتصال', err.message);
      playAudioFeedback(false);
    }
  };

  window.printResultBarcode = function () {
    if (lastAddedCustomer) {
      window.printCustomerBarcode(lastAddedCustomer);
    }
  };

  window.addAnotherUser = function () {
    window.openAddUserModal();
  };

  // ===== PERMANENT DELETE CUSTOMER & ID REUSE MODAL =====
  let activeDeleteCustomerData = null;

  window.openDeleteCustomerModal = function (id, name, phone, inSpace) {
    if (!id) return;

    let customerInSpace = Boolean(inSpace);
    let customerName = name || id;
    let customerPhone = phone || '--';

    if (currentCustomer && currentCustomer.id === id) {
      customerInSpace = Boolean(currentCustomer.inSpace);
      customerName = currentCustomer.name || customerName;
      customerPhone = currentCustomer.phone || customerPhone;
    }

    activeDeleteCustomerData = {
      id,
      name: customerName,
      phone: customerPhone,
      inSpace: customerInSpace
    };

    const modal = document.getElementById('deleteCustomerModal');
    if (!modal) return;

    const elName = document.getElementById('deleteCustName');
    const elId = document.getElementById('deleteCustId');
    const elNoticeId = document.getElementById('deleteCustNoticeId');
    const elPhone = document.getElementById('deleteCustPhone');
    const elSpaceBadge = document.getElementById('deleteCustSpaceBadge');
    const elActiveWarning = document.getElementById('deleteCustActiveWarning');
    const elNotice = document.getElementById('deleteCustNotice');
    const elError = document.getElementById('deleteCustErrorBanner');
    const btnConfirm = document.getElementById('btnConfirmDeleteCust');
    const btnText = document.getElementById('btnConfirmDeleteCustText');

    if (elName) elName.textContent = customerName;
    if (elId) elId.textContent = id;
    if (elNoticeId) elNoticeId.textContent = id;
    if (elPhone) elPhone.textContent = customerPhone;

    if (elError) elError.classList.add('hidden');

    if (elSpaceBadge) {
      if (customerInSpace) {
        elSpaceBadge.className = 'badge badge-in-space';
        elSpaceBadge.textContent = '🟢 متواجد داخل المكان (جلسة نشطة)';
      } else {
        elSpaceBadge.className = 'badge badge-out-space';
        elSpaceBadge.textContent = '🔴 غير متواجد بالفرع';
      }
    }

    // If customer has an active session inside the space, prevent deletion!
    if (customerInSpace) {
      if (elActiveWarning) elActiveWarning.classList.remove('hidden');
      if (elNotice) elNotice.classList.add('hidden');
      if (btnConfirm) {
        btnConfirm.disabled = true;
        btnConfirm.classList.add('disabled');
        btnConfirm.title = 'يجب تسجيل مغادرة العميل (Check-Out) أولاً قبل إمكانية الحذف';
      }
      if (btnText) btnText.textContent = '⛔ غير متاح (جلسة نشطة)';
    } else {
      if (elActiveWarning) elActiveWarning.classList.add('hidden');
      if (elNotice) elNotice.classList.remove('hidden');
      if (btnConfirm) {
        btnConfirm.disabled = false;
        btnConfirm.classList.remove('disabled');
        btnConfirm.title = 'حذف ملف العميل نهائياً وإتاحة الكود لإعادة الاستخدام';
      }
      if (btnText) btnText.textContent = '🗑️ تأكيد الحذف النهائي';
    }

    modal.classList.remove('hidden');
    syncBodyModalLock();
  };

  window.closeDeleteCustomerModal = function () {
    const modal = document.getElementById('deleteCustomerModal');
    if (modal) modal.classList.add('hidden');
    activeDeleteCustomerData = null;
    syncBodyModalLock();
    ensureInputFocus();
  };

  window.executeDeleteCustomer = async function () {
    if (!activeDeleteCustomerData || !activeDeleteCustomerData.id) return;
    if (activeDeleteCustomerData.inSpace) {
      const elError = document.getElementById('deleteCustErrorBanner');
      const elMsg = document.getElementById('deleteCustErrorMsg');
      if (elMsg) elMsg.textContent = 'لا يمكن حذف العميل أثناء وجوده بالفرع. يرجى تسجيل المغادرة أولاً.';
      if (elError) elError.classList.remove('hidden');
      return;
    }

    const id = activeDeleteCustomerData.id;
    const name = activeDeleteCustomerData.name;
    const btnConfirm = document.getElementById('btnConfirmDeleteCust');
    const btnText = document.getElementById('btnConfirmDeleteCustText');
    const elError = document.getElementById('deleteCustErrorBanner');
    const elMsg = document.getElementById('deleteCustErrorMsg');

    if (btnConfirm) btnConfirm.disabled = true;
    if (btnText) btnText.innerHTML = '<span class="spinner-sm"></span> جاري الحذف...';
    if (elError) elError.classList.add('hidden');

    try {
      const res = await fetch(`/api/customers/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: 'receptionist' })
      });
      const result = await res.json();

      if (res.ok && result.success) {
        closeDeleteCustomerModal();
        playAudioFeedback(true);
        loadCustomerRoster();

        if (currentCustomer && currentCustomer.id === id) {
          hideCustomerDetails();
        }

        setBannerState('success', `🗑️ تم حذف العميل: ${name}`, `أصبح الكود (${id}) متاحاً الآن للاستخدام لعميل جديد`);
      } else {
        playAudioFeedback(false);
        if (elMsg) elMsg.textContent = result.message || 'فشل في حذف العميل';
        if (elError) elError.classList.remove('hidden');
        if (btnConfirm) btnConfirm.disabled = false;
        if (btnText) btnText.textContent = '🗑️ تأكيد الحذف النهائي';
      }
    } catch (err) {
      console.error('Delete customer request failed:', err);
      playAudioFeedback(false);
      if (elMsg) elMsg.textContent = 'تعذر الاتصال بالسيرفر. يرجى المحاولة لاحقاً.';
      if (elError) elError.classList.remove('hidden');
      if (btnConfirm) btnConfirm.disabled = false;
      if (btnText) btnText.textContent = '🗑️ تأكيد الحذف النهائي';
    }
  };

  // Keep legacy deleteCustomer entrypoint compatible
  window.deleteCustomer = function (id, name, phone = '', inSpace = false) {
    window.openDeleteCustomerModal(id, name, phone, inSpace);
  };

  // 9. Visual Barcode & QR Code Modal Handlers
  let currentModalCustomer = null;

  window.switchCodeView = function (view) {
    const barcodeView = document.getElementById('barcodeView');
    const qrView = document.getElementById('qrView');
    const tabBarcode = document.getElementById('tabBarcode');
    const tabQr = document.getElementById('tabQr');

    if (view === 'barcode') {
      if (barcodeView) barcodeView.classList.remove('hidden');
      if (qrView) qrView.classList.add('hidden');
      if (tabBarcode) tabBarcode.classList.add('active');
      if (tabQr) tabQr.classList.remove('active');
    } else {
      if (qrView) qrView.classList.remove('hidden');
      if (barcodeView) barcodeView.classList.add('hidden');
      if (tabQr) tabQr.classList.add('active');
      if (tabBarcode) tabBarcode.classList.remove('active');
    }
  };

  window.showQrModal = function (name, id, qrCode, phone = '') {
    currentModalCustomer = { name, id, qrCode, phone };
    currentModalQrCode = qrCode;
    if (modalCustName) modalCustName.textContent = name;
    if (modalCustId) modalCustId.textContent = `Customer ID: ${id}`;
    if (modalRawCode) modalRawCode.textContent = qrCode;

    try {
      if (window.JsBarcode) {
        JsBarcode("#modalBarcodeSvg", qrCode, {
          format: "CODE128",
          width: 2.2,
          height: 85,
          displayValue: true,
          fontSize: 16,
          fontOptions: "bold",
          font: "monospace",
          lineColor: "#000000",
          background: "#ffffff",
          margin: 10
        });
      }
    } catch (err) {
      console.error("JsBarcode generation error:", err);
    }

    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(qrCode)}`;
    if (modalQrImg) modalQrImg.src = qrUrl;

    window.switchCodeView('barcode');
    if (qrModal) qrModal.classList.remove('hidden');
    syncBodyModalLock();
  };

  window.closeQrModal = function () {
    if (qrModal) qrModal.classList.add('hidden');
    syncBodyModalLock();
    ensureInputFocus();
  };

  // 10. Barcode Ticket Printable Function
  window.printCustomerBarcode = function (cust) {
    if (!cust) return;
    const name = cust.name || 'Customer';
    const id = cust.id || 'CUST-0000';
    const qrCode = cust.qrCode || `MIXPOINT:${id}`;
    const phone = cust.phone || '';

    const bcPrintName = document.getElementById('bcPrintName');
    const bcPrintId = document.getElementById('bcPrintId');
    const bcPrintPhone = document.getElementById('bcPrintPhone');

    if (bcPrintName) bcPrintName.textContent = name;
    if (bcPrintId) bcPrintId.textContent = `ID: ${id}`;
    if (bcPrintPhone) bcPrintPhone.textContent = phone ? `Tel: ${phone}` : '';

    try {
      if (window.JsBarcode) {
        JsBarcode("#bcPrintSvg", qrCode, {
          format: "CODE128",
          width: 2.2,
          height: 60,
          displayValue: true,
          fontSize: 16,
          fontOptions: "bold",
          margin: 5
        });
      }
    } catch (e) {
      console.error("Barcode print generation error:", e);
    }

    const ticket = document.getElementById('printableBarcodeTicket');
    if (ticket) ticket.classList.remove('hidden');

    document.body.classList.add('print-mode-barcode');

    setTimeout(() => {
      window.print();
      document.body.classList.remove('print-mode-barcode');
      if (ticket) ticket.classList.add('hidden');
    }, 250);
  };

  window.printActiveCustomerBarcode = function () {
    if (currentCustomer) {
      window.printCustomerBarcode(currentCustomer);
    }
  };

  window.printModalCustomerBarcode = function () {
    if (currentModalCustomer) {
      window.printCustomerBarcode(currentModalCustomer);
    }
  };

  window.printBarcodeById = async function (id) {
    try {
      const res = await fetch('/api/customers');
      const customers = await res.json();
      const cust = customers.find(c => c.id === id);
      if (cust) {
        window.printCustomerBarcode(cust);
      }
    } catch (e) {
      console.error("Error printing barcode by ID:", e);
    }
  };

  window.simulateModalScan = async function () {
    const code = currentModalQrCode;
    window.closeQrModal();
    if (qrInput) qrInput.value = code;
    await performQrSearch(code);
    if (qrInput) qrInput.value = '';
    ensureInputFocus();
  };

  // 10. Thermal Receipt Modal Handlers
  // Hourly Breakdown Formatting Helpers for Receipt Modal
  function formatClientHourOrdinal(hourNumber) {
    const ordinals = [
      '',
      'الساعة الأولى',
      'الساعة الثانية',
      'الساعة الثالثة',
      'الساعة الرابعة',
      'الساعة الخامسة',
      'الساعة السادسة',
      'الساعة السابعة',
      'الساعة الثامنة',
      'الساعة التاسعة',
      'الساعة العاشرة',
      'الساعة الحادية عشرة',
      'الساعة الثانية عشرة'
    ];
    const h = parseInt(hourNumber, 10);
    if (h >= 1 && h < ordinals.length) return ordinals[h];
    return `الساعة ${h}`;
  }

  function formatClientBreakdownRowDescription(item) {
    const baseOrdinal = formatClientHourOrdinal(item.hour);
    if (item.isFree || Number(item.rate) === 0 || (Number(item.cost) === 0 && item.isFree)) {
      if (!item.isFullHour && item.minutes < 60 && item.minutes > 0) {
        return `${baseOrdinal} (${item.minutes} دقيقة - مجانية)`;
      }
      return `${baseOrdinal} (مجانية)`;
    }
    if (item.minChargeApplied) {
      return `${baseOrdinal} (حد أدنى)`;
    }
    if (!item.isFullHour && item.minutes < 60) {
      if (item.completedIncrements === 1) {
        return `${baseOrdinal} (20 دقيقة)`;
      } else if (item.completedIncrements === 2) {
        return `${baseOrdinal} (40 دقيقة)`;
      } else if (item.completedIncrements === 0 && item.minutes > 0) {
        return `${baseOrdinal} (${item.minutes} دقيقة)`;
      }
      return `${baseOrdinal} (${item.minutes} دقيقة)`;
    }
    return baseOrdinal;
  }

  function formatClientBreakdownRowExplanation(item) {
    if (!item) return '';
    const rate = Math.round(Number(item.rate) || 0);
    const cost = Math.round(Number(item.cost) || 0);
    const mins = Math.round(Number(item.minutes) || 0);
    const incs = (item.completedIncrements !== undefined)
      ? item.completedIncrements
      : (mins >= 60 ? 3 : (mins >= 40 ? 2 : (mins >= 20 ? 1 : 0)));

    if (item.isFree || rate === 0) {
      return 'شريحة مجانية بالكامل (0 ج.م)';
    }
    if (item.minChargeApplied) {
      return `تطبيق الحد الأدنى للساعة الأولى: ${cost} ج.م`;
    }
    if (item.isFullHour || mins >= 60 || incs === 3) {
      return `60 دقيقة: ${cost} ج.م إجمالي تراكمي (السعر الكامل: ${rate} ج.م)`;
    }
    if (incs === 2) {
      return `40 دقيقة: ${cost} ج.م إجمالي تراكمي (السعر الكامل: ${rate} ج.م)`;
    }
    if (incs === 1) {
      return `20 دقيقة: ${cost} ج.م (السعر الكامل: ${rate} ج.م)`;
    }
    return `0–19 دقيقة: 0 ج.م (السعر الكامل: ${rate} ج.م)`;
  }

  // 10. Thermal Receipt Modal Handlers
  window.showReceiptModal = function (cust, checkInTimeStr, durationStr, hourlyRate, totalCost, timeCost, wifiCardsCount, wifiFee, extraCards, orders, ordersTotal, discount = 0, subtotal = null, pricingBreakdown = null, invoiceNumber = null, options = {}) {
    if (!receiptModal || !cust) return;

    const summary = cust.lastCheckout || {};
    const invNo = invoiceNumber || summary.invoiceNumber || ('REC-' + Math.floor(1000 + Math.random() * 9000));
    const nowStr = (options && options.timeStr) || new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    const todayStr = (options && options.dateStr) || new Date().toLocaleDateString('ar-EG');
    const rate = Number(hourlyRate) > 0 ? Number(hourlyRate) : (Number(cust.hourlyRate) > 0 ? Number(cust.hourlyRate) : globalHourlyRate);

    const totalCards = Number(wifiCardsCount) >= 1 ? Number(wifiCardsCount) : (Number(summary.wifiCardsCount) >= 1 ? Number(summary.wifiCardsCount) : 1);
    const extraCount = extraCards !== undefined && extraCards !== null ? Number(extraCards) : (summary.extraCards !== undefined ? Number(summary.extraCards) : Math.max(0, totalCards - 1));
    const calculatedWifiFee = wifiFee !== undefined && wifiFee !== null ? Number(wifiFee) : (summary.wifiFee !== undefined ? Number(summary.wifiFee) : extraCount * 5);

    const ordersList = Array.isArray(orders) ? orders : (cust && Array.isArray(cust.orders) ? cust.orders : (summary && Array.isArray(summary.orders) ? summary.orders : []));
    const calcOrdersTotal = ordersTotal !== undefined && ordersTotal !== null ? Number(ordersTotal) : (summary && summary.ordersTotal !== undefined ? Number(summary.ordersTotal) : ordersList.reduce((s, o) => s + (Number(o.price) || 0), 0));

    const discountVal = (discount !== undefined && discount !== null && !isNaN(Number(discount)))
      ? Number(discount)
      : (summary.discount !== undefined ? Number(summary.discount) : 0);

    const calculatedTimeCost = timeCost !== undefined && timeCost !== null
      ? Number(timeCost)
      : (summary.timeCost !== undefined ? Number(summary.timeCost) : rate);

    const subtotalVal = (subtotal !== undefined && subtotal !== null && !isNaN(Number(subtotal)))
      ? Number(subtotal)
      : (summary.subtotal !== undefined ? Number(summary.subtotal) : Math.round((calculatedTimeCost + calculatedWifiFee + calcOrdersTotal) * 10) / 10);

    // Determine final cost with 100% guarantee against 0 (unless 100% free discount)
    let finalCost = 0;
    if (totalCost !== undefined && totalCost !== null && !isNaN(Number(totalCost))) {
      finalCost = Number(totalCost);
    } else if (summary.totalCost !== undefined && summary.totalCost !== null && !isNaN(Number(summary.totalCost))) {
      finalCost = Number(summary.totalCost);
    } else {
      finalCost = Math.max(0, Math.round((subtotalVal - discountVal) * 10) / 10);
    }

    const effectiveCheckIn = checkInTimeStr || summary.checkInTime || cust.checkInTime || '10:00 AM';
    const effectiveDuration = durationStr || summary.durationText || 'ساعة واحدة';

    if (rcptNo) rcptNo.textContent = invNo;
    if (rcptDate) rcptDate.textContent = todayStr;
    const rcptTypeEl = document.getElementById('rcptType');
    if (rcptTypeEl) {
      rcptTypeEl.textContent = (options && options.isReprint) ? 'إعادة طباعة (Reprint)' : 'تسجيل مغادرة (Check-Out)';
    }
    if (rcptName) rcptName.textContent = cust.name;
    if (rcptId) rcptId.textContent = cust.id;
    if (rcptPhone) rcptPhone.textContent = cust.phone;
    if (rcptCheckIn) rcptCheckIn.textContent = effectiveCheckIn;
    if (rcptCheckOut) rcptCheckOut.textContent = summary.checkOutTime || nowStr;
    if (rcptDuration) rcptDuration.textContent = effectiveDuration;

    // Billable duration diff check
    const rcptBillableDiffRow = document.getElementById('rcptBillableDiffRow');
    const rcptBillableDuration = document.getElementById('rcptBillableDuration');
    if (rcptBillableDiffRow && rcptBillableDuration) {
      if (options && options.billableDurationStr && options.billableDurationStr !== effectiveDuration) {
        rcptBillableDiffRow.classList.remove('hidden');
        rcptBillableDuration.textContent = options.billableDurationStr;
      } else {
        rcptBillableDiffRow.classList.add('hidden');
      }
    }

    // Dynamic Progressive Hourly Pricing Breakdown Table
    const breakdownTbody = document.getElementById('rcptPricingBreakdownTbody');
    const breakdownList = (pricingBreakdown && Array.isArray(pricingBreakdown) && pricingBreakdown.length > 0)
      ? pricingBreakdown
      : (summary.pricingBreakdown && Array.isArray(summary.pricingBreakdown) && summary.pricingBreakdown.length > 0
        ? summary.pricingBreakdown
        : (summary.hourlyBreakdown && Array.isArray(summary.hourlyBreakdown) && summary.hourlyBreakdown.length > 0
          ? summary.hourlyBreakdown
          : null));

    if (breakdownTbody) {
      if (breakdownList && breakdownList.length > 0) {
        breakdownTbody.innerHTML = breakdownList.map(item => {
          const desc = formatClientBreakdownRowDescription(item);
          const isFree = item.isFree || Number(item.cost) === 0;
          const priceText = isFree ? '0.00 ج.م' : `${Number(item.cost).toFixed(2)} ج.م`;
          return `
            <tr>
              <td class="rcpt-td-hour">
                <div>${desc}</div>
              </td>
              <td class="rcpt-td-price">${priceText}</td>
            </tr>
          `;
        }).join('');
      } else {
        breakdownTbody.innerHTML = `
          <tr>
            <td class="rcpt-td-hour">حساب الوقت (${rate} ج/س)</td>
            <td class="rcpt-td-price">${calculatedTimeCost.toFixed(2)} ج.م</td>
          </tr>
        `;
      }
    }

    const rcptTimeCost = document.getElementById('rcptTimeCost');
    if (rcptTimeCost) {
      rcptTimeCost.textContent = `EGP ${calculatedTimeCost.toFixed(2)}`;
    }

    // Free entry card row
    const rcptFreeWifiRow = document.getElementById('rcptFreeWifiRow');
    if (rcptFreeWifiRow) {
      rcptFreeWifiRow.classList.remove('hidden');
    }

    // Extra Wi-Fi cards row
    const rcptWifiRow = document.getElementById('rcptWifiRow');
    const rcptWifiLabel = document.getElementById('rcptWifiLabel');
    const rcptWifiCost = document.getElementById('rcptWifiCost');
    if (rcptWifiRow) {
      if (extraCount > 0) {
        rcptWifiRow.classList.remove('hidden');
        if (rcptWifiLabel) rcptWifiLabel.textContent = `كروت إضافية (${extraCount} كارت 2GB × 5ج):`;
        if (rcptWifiCost) rcptWifiCost.textContent = `+ EGP ${calculatedWifiFee.toFixed(2)}`;
      } else {
        rcptWifiRow.classList.remove('hidden');
        if (rcptWifiLabel) rcptWifiLabel.textContent = `كروت إضافية (2GB بـ 5ج):`;
        if (rcptWifiCost) rcptWifiCost.textContent = `0 كارت (0.00 EGP)`;
      }
    }

    // Orders / extra drinks row
    const rcptOrdersRow = document.getElementById('rcptOrdersRow');
    const rcptOrdersCost = document.getElementById('rcptOrdersCost');
    const rcptOrdersList = document.getElementById('rcptOrdersList');
    if (rcptOrdersRow && rcptOrdersList) {
      if (calcOrdersTotal > 0) {
        rcptOrdersRow.style.display = 'flex';
        rcptOrdersCost.textContent = `+ EGP ${calcOrdersTotal.toFixed(2)}`;
        rcptOrdersList.style.display = 'block';
        rcptOrdersList.innerHTML = ordersList.map(o => `
          <div style="display: flex; justify-content: space-between; padding: 1px 0;">
            <span>• ${o.name}</span>
            <strong>${Number(o.price).toFixed(2)} ج</strong>
          </div>
        `).join('');
      } else {
        rcptOrdersRow.style.display = 'none';
        rcptOrdersList.style.display = 'none';
      }
    }

    // Subtotal & Discount rows
    const rcptSubtotalRow = document.getElementById('rcptSubtotalRow');
    const rcptSubtotalVal = document.getElementById('rcptSubtotalVal');
    const rcptDiscountRow = document.getElementById('rcptDiscountRow');
    const rcptDiscountVal = document.getElementById('rcptDiscountVal');

    if (discountVal > 0) {
      if (rcptSubtotalRow) {
        rcptSubtotalRow.style.display = 'flex';
        if (rcptSubtotalVal) rcptSubtotalVal.textContent = `EGP ${subtotalVal.toFixed(2)}`;
      }
      if (rcptDiscountRow) {
        rcptDiscountRow.style.display = 'flex';
        if (rcptDiscountVal) rcptDiscountVal.textContent = `- EGP ${discountVal.toFixed(2)}`;
      }
    } else {
      if (rcptSubtotalRow) rcptSubtotalRow.style.display = 'none';
      if (rcptDiscountRow) rcptDiscountRow.style.display = 'none';
    }

    if (rcptTotalCost) {
      rcptTotalCost.textContent = `EGP ${finalCost.toFixed(2)}`;
    }

    // Paid & Due rows
    const rcptPaidRow = document.getElementById('rcptPaidRow');
    const rcptPaidAmount = document.getElementById('rcptPaidAmount');
    const rcptDueRow = document.getElementById('rcptDueRow');
    const rcptDueAmount = document.getElementById('rcptDueAmount');
    const paidAmt = (options && options.paidAmount !== undefined && options.paidAmount !== null) ? Number(options.paidAmount) : 0;
    if (paidAmt > 0) {
      if (rcptPaidRow) {
        rcptPaidRow.classList.remove('hidden');
        if (rcptPaidAmount) rcptPaidAmount.textContent = `EGP ${paidAmt.toFixed(2)}`;
      }
      if (rcptDueRow) {
        rcptDueRow.classList.remove('hidden');
        if (rcptDueAmount) rcptDueAmount.textContent = `EGP ${Math.max(0, finalCost - paidAmt).toFixed(2)}`;
      }
    } else {
      if (rcptPaidRow) rcptPaidRow.classList.add('hidden');
      if (rcptDueRow) rcptDueRow.classList.add('hidden');
    }

    if (rcptBalance) rcptBalance.textContent = `EGP ${cust.balance || 0}`;

    try {
      if (window.JsBarcode) {
        JsBarcode("#receiptBarcodeSvg", invNo, {
          format: "CODE128",
          width: 1.5,
          height: 35,
          displayValue: false,
          margin: 0
        });
      }
    } catch (e) { }

    receiptModal.classList.remove('hidden');
    syncBodyModalLock();

    // Trigger rich live thermal simulation preview
    openThermalStudioModal('checkout', {
      invoiceId: invNo,
      customerId: cust.id,
      customerName: cust.name,
      source: 'recent_invoices'
    });
  };

  // ====================================================
  // Thermal Print Preview & Simulation Studio Controller
  // ====================================================
  let currentStudioTab = 'checkout';
  let studioState = {
    type: 'checkout',
    source: 'sim',
    invoiceId: null,
    customerId: null,
    customerName: null,
    wifiCode: null,
    note: null
  };

  window.openThermalStudioModal = async function (type = 'checkout', params = {}) {
    const modal = document.getElementById('receiptModal');
    if (!modal) return;
    currentStudioTab = type || 'checkout';
    studioState = {
      type: currentStudioTab,
      source: params.source || (params.invoiceId ? 'recent_invoices' : (params.customerId ? 'active_customers' : 'sim')),
      invoiceId: params.invoiceId || null,
      customerId: params.customerId || null,
      customerName: params.customerName || (params.cust ? params.cust.name : null),
      wifiCode: params.wifiCode || null,
      note: params.note || null
    };

    const srcSelect = document.getElementById('studioSourceSelect');
    if (srcSelect) {
      srcSelect.value = studioState.source;
    }

    updateStudioTabButtons();
    modal.classList.remove('hidden');
    syncBodyModalLock();

    await populateStudioEntities();
    await renderThermalStudioPreview();
  };

  window.switchPrintStudioTab = async function (type) {
    if (!type) return;
    currentStudioTab = type;
    studioState.type = type;
    updateStudioTabButtons();
    await populateStudioEntities();
    await renderThermalStudioPreview();
  };

  function updateStudioTabButtons() {
    ['checkout', 'checkin', 'wifi'].forEach(t => {
      const btn = document.getElementById(`studioTab_${t}`);
      if (btn) {
        if (t === currentStudioTab) {
          btn.classList.add('active');
        } else {
          btn.classList.remove('active');
        }
      }
    });

    const titleEl = document.getElementById('thermalStudioTitle');
    if (titleEl) {
      if (currentStudioTab === 'checkout') titleEl.textContent = 'معاينة إيصال تسجيل المغادرة والحساب (Check-Out)';
      else if (currentStudioTab === 'checkin') titleEl.textContent = 'معاينة تذكرة تسجيل الدخول وكارت الترحيب (Check-In)';
      else if (currentStudioTab === 'wifi') titleEl.textContent = 'معاينة كارت كود الواي فاي (Wi-Fi Voucher)';
    }
  }

  window.onStudioSourceChange = async function () {
    const srcSelect = document.getElementById('studioSourceSelect');
    if (!srcSelect) return;
    studioState.source = srcSelect.value;
    if (studioState.source === 'sim') {
      studioState.customerId = null;
      studioState.invoiceId = null;
    }
    await populateStudioEntities();
    await renderThermalStudioPreview();
  };

  window.onStudioEntityChange = async function () {
    const entSelect = document.getElementById('studioEntitySelect');
    if (!entSelect) return;
    const val = entSelect.value;
    if (studioState.source === 'active_customers') {
      studioState.customerId = val;
    } else if (studioState.source === 'recent_invoices') {
      studioState.invoiceId = val;
    }
    await renderThermalStudioPreview();
  };

  async function populateStudioEntities() {
    const srcSelect = document.getElementById('studioSourceSelect');
    const entSelect = document.getElementById('studioEntitySelect');
    if (!srcSelect || !entSelect) return;

    const source = srcSelect.value;
    if (source === 'sim') {
      entSelect.classList.add('hidden');
      entSelect.innerHTML = '';
      return;
    }

    entSelect.classList.remove('hidden');
    entSelect.innerHTML = '<option value="">⏳ جاري التحميل...</option>';

    if (source === 'active_customers') {
      try {
        const res = await fetch('/api/active-sessions');
        const data = await res.json();
        const list = Array.isArray(data) ? data : (data.activeSessions || data.data || []);
        if (list.length === 0) {
          entSelect.innerHTML = '<option value="">لا يوجد عملاء متواجدين حالياً بالمكان</option>';
        } else {
          entSelect.innerHTML = list.map(c => {
            const cid = c.id || c.customerId;
            const cname = c.name || c.customerName || cid;
            const selected = (cid === studioState.customerId) ? 'selected' : '';
            return `<option value="${cid}" ${selected}>${cname} (${cid})</option>`;
          }).join('');
          if (!studioState.customerId && list[0]) {
            studioState.customerId = list[0].id || list[0].customerId;
          }
        }
      } catch (e) {
        entSelect.innerHTML = '<option value="">تعذر جلب العملاء المتواجدين</option>';
      }
    } else if (source === 'recent_invoices') {
      try {
        const res = await fetch('/api/financial/invoices?limit=25');
        const data = await res.json();
        const invoices = Array.isArray(data) ? data : (data.invoices || data.data || []);
        if (invoices.length === 0) {
          entSelect.innerHTML = '<option value="">لا توجد فواتير سابقة مسجلة</option>';
        } else {
          entSelect.innerHTML = invoices.map(inv => {
            const num = inv.invoiceNumber || inv.id;
            const cname = inv.customerName || inv.customerId || 'عميل';
            const total = inv.totalAmount || inv.totalCost || 0;
            const selected = (inv.id === studioState.invoiceId || num === studioState.invoiceId) ? 'selected' : '';
            return `<option value="${inv.id}" ${selected}>${num} - ${cname} (${total} ج.م)</option>`;
          }).join('');
          if (!studioState.invoiceId && invoices[0]) {
            studioState.invoiceId = invoices[0].id;
          }
        }
      } catch (e) {
        entSelect.innerHTML = '<option value="">تعذر جلب الفواتير</option>';
      }
    }
  }

  window.renderThermalStudioPreview = async function () {
    const iframe = document.getElementById('thermalStudioIframe');
    const loadingEl = document.getElementById('thermalStudioLoading');
    if (!iframe) return;

    if (loadingEl) loadingEl.classList.remove('hidden');

    try {
      const payload = {
        type: currentStudioTab,
        customerId: studioState.customerId || undefined,
        invoiceId: studioState.invoiceId || undefined,
        customerName: studioState.customerName || undefined,
        wifiCode: studioState.wifiCode || undefined,
        note: studioState.note || undefined
      };

      const res = await fetch('/api/print/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (data && data.success && data.html) {
        iframe.srcdoc = data.html;
      } else {
        iframe.srcdoc = `<div style="font-family:sans-serif; text-align:center; padding:40px; color:#ef4444;" dir="rtl">
          <h3>تعذر تحميل المعاينة</h3>
          <p>${(data && data.error) || 'حدث خطأ أثناء إنشاء كود الإيصال الفعلي'}</p>
        </div>`;
      }
    } catch (err) {
      console.error('Error fetching print preview:', err);
      iframe.srcdoc = `<div style="font-family:sans-serif; text-align:center; padding:40px; color:#ef4444;" dir="rtl">
        <h3>تعذر الاتصال بالخادم</h3>
        <p>${err.message}</p>
      </div>`;
    } finally {
      if (loadingEl) loadingEl.classList.add('hidden');
    }
  };

  window.executePhysicalThermalPrint = async function () {
    const confirmMsg = currentStudioTab === 'checkout'
      ? 'هل أنت متأكد من رغبتك في طباعة إيصال المغادرة والحساب الفعلي على طابعة الإيصالات الورقية؟'
      : (currentStudioTab === 'checkin'
        ? 'هل أنت متأكد من رغبتك في طباعة تذكرة تسجيل الدخول الفعلية على طابعة الإيصالات الورقية؟'
        : 'هل أنت متأكد من رغبتك في طباعة كارت كود الواي فاي الفعلي على طابعة الإيصالات الورقية؟');

    if (!confirm(confirmMsg)) {
      return;
    }

    try {
      const payload = {
        type: currentStudioTab,
        customerId: studioState.customerId || undefined,
        invoiceId: studioState.invoiceId || undefined,
        customerName: studioState.customerName || undefined,
        wifiCode: studioState.wifiCode || undefined,
        note: studioState.note || undefined,
        confirmPhysical: true
      };

      const res = await fetch('/api/print/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (data.success) {
        if (typeof playAudioFeedback === 'function') playAudioFeedback(true);
        if (typeof setBannerState === 'function') {
          setBannerState('success', 'طباعة إيصال حراري', data.message || 'تم إرسال الإيصال الفعلي للطابعة الورقية بنجاح 🖨️');
        } else {
          alert(data.message || 'تم إرسال الإيصال الفعلي للطابعة الورقية بنجاح 🖨️');
        }
      } else {
        alert(data.message || 'تعذر إرسال الإيصال للطابعة');
      }
    } catch (err) {
      console.error('Print execute error:', err);
      alert('فشل الاتصال بالخادم لإرسال أمر الطباعة');
    }
  };

  window.printThermalIframe = function () {
    const iframe = document.getElementById('thermalStudioIframe');
    if (iframe && iframe.contentWindow) {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch (e) {
        window.print();
      }
    } else {
      window.print();
    }
  };

  window.closeReceiptModal = function () {
    if (receiptModal) receiptModal.classList.add('hidden');
    syncBodyModalLock();
    ensureInputFocus();
  };

  window.printReceipt = function () {
    window.printThermalIframe();
  };

  // Dedicated Historical Invoice Receipt Preview & Print
  window.previewHistoricalReceiptModal = async function (invoiceId) {
    if (!invoiceId) return;
    openThermalStudioModal('checkout', {
      invoiceId: invoiceId,
      source: 'recent_invoices'
    });
  };

  // Direct Thermal Re-print to Physical Epson Printer
  window.reprintInvoiceThermal = async function (invoiceId) {
    if (!invoiceId) return;
    try {
      const res = await fetch(`/api/financial/invoices/${encodeURIComponent(invoiceId)}/print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: 'cashier' })
      });
      const result = await res.json();
      if (result.success) {
        if (typeof playAudioFeedback === 'function') playAudioFeedback(true);
        if (typeof setBannerState === 'function') {
          setBannerState('success', 'إعادة طباعة الفاتورة', result.message || 'تم إرسال الفاتورة للطابعة بنجاح 🖨️');
        } else {
          alert(result.message || 'تم إرسال الفاتورة للطابعة بنجاح');
        }
      } else {
        alert('خطأ أثناء إعادة الطباعة: ' + (result.message || 'Unknown error'));
      }
    } catch (err) {
      console.error('Thermal reprint error:', err);
      alert('فشل في الاتصال بالخادم لإعادة الطباعة');
    }
  };

  // ==========================================================================
  // ADD ORDER / EXTRA CHARGE MODAL LOGIC (شاي، قهوة، مشروبات، سناكس)
  // ==========================================================================
  let orderTargetCustomerId = null;

  function populateOrderCustomerDropdown(selectedId = null) {
    const selectEl = document.getElementById('orderCustomerSelect');
    if (!selectEl) return;
    selectEl.innerHTML = `<option value="">-- اضغط لاختيار العميل --</option>`;

    // Sort or filter: inSpace customers first
    if (Array.isArray(allCustomersList)) {
      const inSpaceCusts = allCustomersList.filter(c => c.inSpace);
      const outCusts = allCustomersList.filter(c => !c.inSpace);

      if (inSpaceCusts.length > 0) {
        const groupIn = document.createElement('optgroup');
        groupIn.label = '🟢 العملاء المتواجدون بالفرع حالياً';
        inSpaceCusts.forEach(c => {
          const opt = document.createElement('option');
          opt.value = c.id;
          const ordersCount = Array.isArray(c.orders) ? c.orders.length : 0;
          const ordersTotal = Array.isArray(c.orders) ? c.orders.reduce((sum, o) => sum + (Number(o.price) || 0), 0) : 0;
          const ordersTxt = ordersCount > 0 ? ` - ${ordersCount} طلبات • ${ordersTotal.toFixed(2)} EGP` : '';
          opt.textContent = `${c.name} (${c.id}) [🟢 في المكان${ordersTxt}]`;
          groupIn.appendChild(opt);
        });
        selectEl.appendChild(groupIn);
      }

      if (outCusts.length > 0) {
        const groupOut = document.createElement('optgroup');
        groupOut.label = '🔴 باقي العملاء';
        outCusts.forEach(c => {
          const opt = document.createElement('option');
          opt.value = c.id;
          opt.textContent = `${c.name} (${c.id}) [خارج المكان]`;
          groupOut.appendChild(opt);
        });
        selectEl.appendChild(groupOut);
      }
    }

    if (selectedId) {
      selectEl.value = selectedId;
      orderTargetCustomerId = selectedId;
    }
  }

  window.openAddOrderModal = function (targetCustomerId = null) {
    const modal = document.getElementById('addOrderModal');
    if (!modal) return;

    // Determine target customer
    let targetId = targetCustomerId;
    if (!targetId && currentCustomer && currentCustomer.inSpace) {
      targetId = currentCustomer.id;
    } else if (!targetId && Array.isArray(allCustomersList)) {
      const firstIn = allCustomersList.find(c => c.inSpace);
      if (firstIn) targetId = firstIn.id;
    }

    orderTargetCustomerId = targetId;
    populateOrderCustomerDropdown(targetId);
    if (typeof refreshAddOrderModalCustomerOrders === 'function') {
      refreshAddOrderModalCustomerOrders(targetId);
    }

    // Reset inputs
    const nameInput = document.getElementById('orderItemName');
    const priceInput = document.getElementById('orderItemPrice');
    if (nameInput) nameInput.value = '';
    if (priceInput) priceInput.value = '';

    // Remove active chips
    document.querySelectorAll('.btn-order-chip').forEach(c => c.classList.remove('active'));

    modal.classList.remove('hidden');
    syncBodyModalLock();
    setTimeout(() => {
      if (nameInput) nameInput.focus({ preventScroll: true });
    }, 150);
  };

  window.closeAddOrderModal = function () {
    const modal = document.getElementById('addOrderModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
    ensureInputFocus();
  };

  window.onOrderCustomerSelected = function (val) {
    orderTargetCustomerId = val;
    if (typeof refreshAddOrderModalCustomerOrders === 'function') {
      refreshAddOrderModalCustomerOrders(val);
    }
  };

  window.selectOrderPreset = function (name, price) {
    const nameInput = document.getElementById('orderItemName');
    const priceInput = document.getElementById('orderItemPrice');

    // Toggle chip styling
    document.querySelectorAll('.btn-order-chip').forEach(btn => {
      if (name && btn.textContent.includes(name)) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });

    if (nameInput) nameInput.value = name || '';
    if (priceInput) priceInput.value = price !== '' ? price : '';

    if (!name) {
      if (nameInput) {
        nameInput.focus({ preventScroll: true });
        nameInput.select();
      }
    } else if (priceInput && (!price || price === '')) {
      priceInput.focus({ preventScroll: true });
    }
  };

  window.submitAddOrder = async function (e) {
    if (e && e.preventDefault) e.preventDefault();

    const selectEl = document.getElementById('orderCustomerSelect');
    const custId = orderTargetCustomerId || (selectEl ? selectEl.value : null);

    if (!custId) {
      alert('يرجى اختيار العميل أولاً لإضافة الطلب لحسابه');
      if (selectEl) selectEl.focus({ preventScroll: true });
      return;
    }

    const nameInput = document.getElementById('orderItemName');
    const priceInput = document.getElementById('orderItemPrice');
    const btnSubmit = document.getElementById('btnSubmitOrder');

    const itemName = (nameInput ? nameInput.value : '').trim();
    const itemPrice = parseFloat(priceInput ? priceInput.value : 0);

    if (!itemName) {
      alert('يرجى كتابة اسم الطلب أو المشروب (مثال: شاي، قهوة تركي)');
      if (nameInput) nameInput.focus({ preventScroll: true });
      return;
    }
    if (isNaN(itemPrice) || itemPrice <= 0) {
      alert('يرجى كتابة سعر صحيح للطلب (مثال: 15)');
      if (priceInput) priceInput.focus({ preventScroll: true });
      return;
    }

    if (btnSubmit) {
      btnSubmit.disabled = true;
      btnSubmit.innerHTML = `⏳ جاري الإضافة...`;
    }

    try {
      const res = await fetch(`/api/customers/${custId}/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: itemName, price: itemPrice })
      });
      const data = await res.json();

      if (data.success && data.data) {
        const updatedCust = data.data;
        closeAddOrderModal();

        // Update local list
        if (Array.isArray(allCustomersList)) {
          const idx = allCustomersList.findIndex(c => c.id === updatedCust.id);
          if (idx !== -1) allCustomersList[idx] = updatedCust;
        }

        // Re-render if currently displayed
        if (currentCustomer && currentCustomer.id === updatedCust.id) {
          currentCustomer = updatedCust;
          renderCustomerDetails(updatedCust);
        }

        loadCustomerRoster();
        playAudioFeedback(true);
        setBannerState('success', `☕ تمت إضافة "${itemName}" بنجاح`, `تم تسجيل ${itemPrice} جنيه على حساب ${updatedCust.name}`);
      } else {
        alert(data.message || 'حدث خطأ أثناء إضافة الطلب');
      }
    } catch (err) {
      console.error('Error adding order:', err);
      alert('حدث خطأ في الاتصال بالسيرفر');
    } finally {
      if (btnSubmit) {
        btnSubmit.disabled = false;
        btnSubmit.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg> ➕ إضافة للحساب وتأكيد`;
      }
    }
  };

  // ==========================================================================
  // SAFE CANCEL / REMOVE EXTRA ORDER CONTROLLER & MODAL
  // ==========================================================================
  let pendingCancelOrderData = null;

  window.openCustomerProfile = async function (id) {
    if (!id) return;
    try {
      let cust = (Array.isArray(allCustomersList) && allCustomersList.find(c => c.id === id));
      const res = await fetch(`/api/customers/qr/${encodeURIComponent(id)}`);
      const json = await res.json();
      if (json.success && json.data) {
        cust = json.data;
      }
      if (cust) {
        currentCustomer = cust;
        renderCustomerDetails(cust);
        const card = document.getElementById('customerCard');
        if (card) {
          card.classList.remove('hidden');
          card.scrollIntoView({ behavior: 'smooth' });
        }
      }
    } catch (e) {
      console.error('Error opening customer profile:', e);
    }
  };

  window.refreshAddOrderModalCustomerOrders = function (targetCustOrId) {
    const box = document.getElementById('modalCurrentOrdersBox');
    const list = document.getElementById('modalCurrentOrdersList');
    const badge = document.getElementById('modalCurrentOrdersCount');
    if (!box || !list) return;

    let cust = null;
    if (targetCustOrId && typeof targetCustOrId === 'object') {
      cust = targetCustOrId;
    } else if (targetCustOrId) {
      cust = (Array.isArray(allCustomersList) && allCustomersList.find(c => c.id === targetCustOrId)) ||
        (currentCustomer && currentCustomer.id === targetCustOrId ? currentCustomer : null);
    }

    const orders = (cust && Array.isArray(cust.orders)) ? cust.orders : [];
    if (orders.length === 0) {
      box.classList.add('hidden');
      list.innerHTML = '';
      if (badge) badge.textContent = '0 طلبات';
      return;
    }

    const modalOrdersTotal = orders.reduce((sum, o) => sum + (Number(o.price) || 0), 0);
    if (badge) {
      badge.textContent = modalOrdersTotal > 0
        ? `${orders.length} طلبات • ${modalOrdersTotal.toFixed(2)} EGP`
        : `${orders.length} طلبات`;
    }
    box.classList.remove('hidden');
    list.innerHTML = orders.map(o => `
      <div class="modal-current-order-item">
        <div class="modal-current-order-info">
          <span class="modal-current-order-name">☕ ${escapeHtml(o.name)}</span>
          <span class="modal-current-order-time">${escapeHtml(o.time || '')}</span>
          <span class="modal-current-order-price">${Number(o.price).toFixed(2)} EGP</span>
        </div>
        <button type="button" class="btn-remove-order" onclick="openCancelOrderModal('${cust.id}', '${o.id}', '${escapeAttr(o.name)}', ${Number(o.price)})" title="إلغاء واستبعاد هذا الطلب (أضيف بالخطأ)" aria-label="إلغاء الطلب">✕ إلغاء</button>
      </div>
    `).join('');
  };

  window.toggleCustomCancelReason = function (val) {
    const customInput = document.getElementById('cancelOrderReasonCustom');
    if (!customInput) return;
    if (val === 'أخرى') {
      customInput.classList.remove('hidden');
      customInput.focus({ preventScroll: true });
    } else {
      customInput.classList.add('hidden');
    }
  };

  window.openCancelOrderModal = function (customerId, orderId, orderName, orderPrice) {
    const cust = (Array.isArray(allCustomersList) && allCustomersList.find(c => c.id === customerId)) ||
      (currentCustomer && currentCustomer.id === customerId ? currentCustomer : null);

    const custName = cust ? cust.name : customerId;
    pendingCancelOrderData = {
      customerId,
      orderId,
      orderName: orderName || 'طلب إضافي',
      orderPrice: Number(orderPrice) || 0,
      customerName: custName
    };

    const modal = document.getElementById('cancelOrderModal');
    const itemNameEl = document.getElementById('cancelOrderItemName');
    const itemPriceEl = document.getElementById('cancelOrderItemPrice');
    const custInfoEl = document.getElementById('cancelOrderCustInfo');
    const reasonSelect = document.getElementById('cancelOrderReason');
    const customReasonInput = document.getElementById('cancelOrderReasonCustom');
    const btnConfirm = document.getElementById('btnConfirmCancelOrder');
    const btnText = document.getElementById('btnConfirmCancelOrderText');

    if (itemNameEl) itemNameEl.textContent = `☕ ${orderName || '--'}`;
    if (itemPriceEl) itemPriceEl.textContent = `${Number(orderPrice || 0).toFixed(2)} EGP`;
    if (custInfoEl) custInfoEl.textContent = `${custName} (${customerId})`;
    if (reasonSelect) reasonSelect.value = 'أضيف بالخطأ';
    if (customReasonInput) {
      customReasonInput.value = '';
      customReasonInput.classList.add('hidden');
    }
    if (btnConfirm) btnConfirm.disabled = false;
    if (btnText) btnText.textContent = '🗑️ تأكيد استبعاد وإلغاء الطلب';

    if (modal) {
      modal.classList.remove('hidden');
      syncBodyModalLock();
    }
  };

  window.closeCancelOrderModal = function () {
    const modal = document.getElementById('cancelOrderModal');
    if (modal) modal.classList.add('hidden');
    pendingCancelOrderData = null;
    syncBodyModalLock();
    ensureInputFocus();
  };

  window.executeCancelOrder = async function () {
    if (!pendingCancelOrderData) return;

    const { customerId, orderId, orderName, orderPrice, customerName } = pendingCancelOrderData;
    const reasonSelect = document.getElementById('cancelOrderReason');
    const customReasonInput = document.getElementById('cancelOrderReasonCustom');
    const btnConfirm = document.getElementById('btnConfirmCancelOrder');
    const btnText = document.getElementById('btnConfirmCancelOrderText');

    let reason = (reasonSelect ? reasonSelect.value : 'أضيف بالخطأ');
    if (reason === 'أخرى' && customReasonInput && customReasonInput.value.trim()) {
      reason = customReasonInput.value.trim();
    }

    // Prevent accidental duplicate submissions
    if (btnConfirm) btnConfirm.disabled = true;
    if (btnText) btnText.textContent = '⏳ جاري الإلغاء والاستبعاد...';

    try {
      const res = await fetch(`/api/customers/${encodeURIComponent(customerId)}/orders/${encodeURIComponent(orderId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason,
          operator: 'local-receptionist'
        })
      });

      const data = await res.json();

      if (res.ok && data.success && data.data) {
        const updatedCust = data.data;

        // Update local list
        if (Array.isArray(allCustomersList)) {
          const idx = allCustomersList.findIndex(c => c.id === updatedCust.id);
          if (idx !== -1) allCustomersList[idx] = updatedCust;
        }

        // Re-render Customer Card if currently viewing
        if (currentCustomer && currentCustomer.id === updatedCust.id) {
          currentCustomer = updatedCust;
          renderCustomerDetails(updatedCust);
        }

        // If Quick Check-out modal is open for this customer, refresh it
        if (typeof checkoutModalCustomer !== 'undefined' && checkoutModalCustomer && checkoutModalCustomer.id === updatedCust.id) {
          if (typeof openCheckOutModal === 'function') {
            openCheckOutModal(updatedCust.id);
          }
        }

        // If Add Order modal is open, refresh customer orders list inside it
        if (typeof refreshAddOrderModalCustomerOrders === 'function') {
          refreshAddOrderModalCustomerOrders(updatedCust);
        }

        // Refresh customer roster table and mobile cards
        loadCustomerRoster();

        playAudioFeedback(true);
        closeCancelOrderModal();

        const remainingTotal = updatedCust.orders ? updatedCust.orders.reduce((sum, o) => sum + (Number(o.price) || 0), 0) : 0;
        setBannerState('idle', `🗑️ تم استبعاد "${orderName}" (${orderPrice} ج) بنجاح`, `تم تحديث حساب العميل ${customerName} (إجمالي الطلبات المتبقية: ${remainingTotal.toFixed(2)} ج)`);
      } else {
        playAudioFeedback(false);
        alert(data.message || 'فشل في إلغاء الطلب من حساب العميل');
        if (btnConfirm) btnConfirm.disabled = false;
        if (btnText) btnText.textContent = '🗑️ تأكيد استبعاد وإلغاء الطلب';
      }
    } catch (err) {
      console.error('Cancel order network error:', err);
      playAudioFeedback(false);
      alert('حدث خطأ في الاتصال بالسيرفر أثناء إلغاء الطلب: ' + err.message);
      if (btnConfirm) btnConfirm.disabled = false;
      if (btnText) btnText.textContent = '🗑️ تأكيد استبعاد وإلغاء الطلب';
    }
  };

  // Backwards compatibility for any legacy callers
  window.deleteCustomerOrder = function (customerId, orderId, orderName) {
    const cust = (Array.isArray(allCustomersList) && allCustomersList.find(c => c.id === customerId)) ||
      (currentCustomer && currentCustomer.id === customerId ? currentCustomer : null);
    let orderPrice = 0;
    if (cust && Array.isArray(cust.orders)) {
      const found = cust.orders.find(o => o.id === orderId);
      if (found) orderPrice = found.price;
    }
    openCancelOrderModal(customerId, orderId, orderName, orderPrice);
  };

  // ==========================================================================
  // WI-FI VOUCHER MODAL LOGIC (GUEST OR REGISTERED CUSTOMER)
  // ==========================================================================
  let lastIssuedWifiCode = null;
  let lastIssuedWifiNote = 'جست خارجي';
  let lastIssuedWifiCustomerId = null;
  let currentWifiRecipientMode = 'guest'; // 'guest' | 'customer'
  let selectedWifiCustomerId = null;

  function populateWifiCustomerDropdown() {
    const selectEl = document.getElementById('guestWifiCustomerSelect');
    if (!selectEl) return;
    const currentVal = selectEl.value;
    selectEl.innerHTML = `<option value="">-- اضغط لاختيار العميل المسجل --</option>`;
    if (Array.isArray(allCustomersList)) {
      allCustomersList.forEach(c => {
        const opt = document.createElement('option');
        opt.value = c.id;
        const inSpaceText = c.inSpace ? '🟢 في المكان' : '⚪ بالخارج';
        opt.textContent = `${c.name} (${c.id}) - ${c.phone || '-'} [${inSpaceText}]`;
        selectEl.appendChild(opt);
      });
    }
    if (currentVal) selectEl.value = currentVal;
  }

  window.switchWifiRecipientMode = function (mode) {
    currentWifiRecipientMode = mode;
    const tabGuest = document.getElementById('tabWifiGuest');
    const tabCustomer = document.getElementById('tabWifiCustomer');
    const custGroup = document.getElementById('wifiCustomerSelectGroup');
    const chipsGroup = document.getElementById('wifiQuickChipsGroup');
    const noteLabel = document.getElementById('wifiNoteLabel');
    const noteInput = document.getElementById('guestWifiNote');
    const custSelect = document.getElementById('guestWifiCustomerSelect');
    const previewCard = document.getElementById('wifiCustPreviewCard');

    if (mode === 'customer') {
      if (tabGuest) tabGuest.classList.remove('active');
      if (tabCustomer) tabCustomer.classList.add('active');
      if (custGroup) custGroup.classList.remove('hidden');
      if (chipsGroup) chipsGroup.classList.add('hidden');
      if (noteLabel) noteLabel.textContent = 'ملاحظة إضافية (اختياري)';
      if (noteInput) {
        noteInput.placeholder = 'مثال: كارت إضافي، للابتوب، مرافق...';
        if (noteInput.value === 'جست خارجي') noteInput.value = '';
      }
      populateWifiCustomerDropdown();
      if (selectedWifiCustomerId && custSelect) {
        custSelect.value = selectedWifiCustomerId;
        onWifiCustomerSelectChange(selectedWifiCustomerId);
      }
    } else {
      if (tabCustomer) tabCustomer.classList.remove('active');
      if (tabGuest) tabGuest.classList.add('active');
      if (custGroup) custGroup.classList.add('hidden');
      if (chipsGroup) chipsGroup.classList.remove('hidden');
      if (previewCard) previewCard.classList.add('hidden');
      if (noteLabel) noteLabel.textContent = 'اسم الضيف أو البيان / الملاحظة *';
      if (noteInput) {
        noteInput.placeholder = 'مثال: جست خارجي، ضيف مستر أحمد...';
        if (!noteInput.value) noteInput.value = 'جست خارجي';
      }
      selectedWifiCustomerId = null;
    }
  };

  window.onWifiCustomerSelectChange = function (custId) {
    selectedWifiCustomerId = custId || null;
    const previewCard = document.getElementById('wifiCustPreviewCard');
    const nameEl = document.getElementById('wifiPreviewCustName');
    const infoEl = document.getElementById('wifiPreviewCustInfo');

    if (!custId || !Array.isArray(allCustomersList)) {
      if (previewCard) previewCard.classList.add('hidden');
      return;
    }

    const cust = allCustomersList.find(c => c.id === custId);
    if (cust && previewCard && nameEl && infoEl) {
      previewCard.classList.remove('hidden');
      nameEl.textContent = `👤 ${cust.name} (${cust.id})`;
      infoEl.textContent = `📱 هاتف: ${cust.phone || '-'} • ${cust.inSpace ? '🟢 متواجد بالفرع حالياً' : '⚪ غير مسجل دخول'}`;
    }
  };

  window.openWifiForCurrentCustomer = function () {
    if (!currentCustomer) return;
    openGuestWifiModal();
    switchWifiRecipientMode('customer');
    selectedWifiCustomerId = currentCustomer.id;
    const custSelect = document.getElementById('guestWifiCustomerSelect');
    if (custSelect) {
      custSelect.value = currentCustomer.id;
      onWifiCustomerSelectChange(currentCustomer.id);
    }
  };

  window.openGuestWifiModal = async function () {
    const modal = document.getElementById('guestWifiModal');
    const formSection = document.getElementById('wifiModalFormSection');
    const resultSection = document.getElementById('wifiModalResultSection');
    const noteInput = document.getElementById('guestWifiNote');

    if (formSection) formSection.classList.remove('hidden');
    if (resultSection) resultSection.classList.add('hidden');

    // Default to guest mode unless opened for a specific customer
    switchWifiRecipientMode('guest');

    // Reset quick chips
    document.querySelectorAll('.btn-wifi-chip').forEach(c => c.classList.remove('active'));
    const firstChip = document.querySelector('.btn-wifi-chip');
    if (firstChip) firstChip.classList.add('active');

    if (modal) modal.classList.remove('hidden');
    syncBodyModalLock();

    // Fetch and display remaining available codes count
    updateWifiPoolCount();

    setTimeout(() => {
      if (noteInput) {
        noteInput.focus({ preventScroll: true });
        noteInput.select();
      }
    }, 100);
  };

  window.closeGuestWifiModal = function () {
    const modal = document.getElementById('guestWifiModal');
    if (modal) modal.classList.add('hidden');
    selectedWifiCustomerId = null;
    syncBodyModalLock();
    ensureInputFocus();
  };

  window.setGuestWifiNote = function (text, btn) {
    const noteInput = document.getElementById('guestWifiNote');
    if (noteInput) {
      noteInput.value = text;
      noteInput.focus({ preventScroll: true });
    }
    if (btn) {
      document.querySelectorAll('.btn-wifi-chip').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
    }
  };

  async function updateWifiPoolCount() {
    const countEl = document.getElementById('wifiAvailableCount');
    if (!countEl) return;
    try {
      const res = await fetch('/api/wifi/codes');
      const data = await res.json();
      if (data && typeof data.available === 'number') {
        countEl.textContent = data.available;
      }
    } catch (e) {
      countEl.textContent = '--';
    }
  }

  window.confirmIssueGuestWifi = async function () {
    const noteInput = document.getElementById('guestWifiNote');
    const printCheckbox = document.getElementById('guestWifiPrintCheckbox');
    const btnSubmit = document.getElementById('btnSubmitGuestWifi');
    const custSelect = document.getElementById('guestWifiCustomerSelect');

    const printReceipt = printCheckbox ? printCheckbox.checked : true;
    let customerId = null;
    let note = (noteInput && noteInput.value.trim()) || '';

    if (currentWifiRecipientMode === 'customer') {
      customerId = (custSelect && custSelect.value) || selectedWifiCustomerId;
      if (!customerId) {
        alert('⚠️ يرجى اختيار العميل من القائمة أولاً!');
        if (custSelect) custSelect.focus({ preventScroll: true });
        return;
      }
    } else {
      if (!note) note = 'جست خارجي';
    }

    if (btnSubmit) {
      btnSubmit.disabled = true;
      btnSubmit.textContent = '⏳ جاري الإصدار...';
    }

    try {
      const res = await fetch('/api/wifi/issue-guest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note, customerId, printReceipt })
      });
      const data = await res.json();

      if (data.success && data.code) {
        lastIssuedWifiCode = data.code;
        lastIssuedWifiNote = data.note;
        lastIssuedWifiCustomerId = customerId;

        playAudioFeedback(true);
        const recipientDesc = data.customer ? `العميل: ${data.customer.name} (${data.customer.id})` : data.note;
        setBannerState('success', `📶 تم إصدار كود واي فاي لـ: ${recipientDesc}`, `الكود: ${data.code} ${data.printed ? '(تم إرساله للطابعة 🖨️)' : ''}`);

        // Show result view in modal
        const formSection = document.getElementById('wifiModalFormSection');
        const resultSection = document.getElementById('wifiModalResultSection');
        const targetEl = document.getElementById('wifiResultTarget');
        const codeValEl = document.getElementById('wifiResultCodeVal');

        if (formSection) formSection.classList.add('hidden');
        if (resultSection) resultSection.classList.remove('hidden');
        if (targetEl) targetEl.textContent = `جهة الصرف: ${recipientDesc}`;
        if (codeValEl) codeValEl.textContent = data.code;

        // Refresh database roster
        loadCustomerRoster();
      } else {
        alert(data.message || 'فشل في إصدار الكود');
        playAudioFeedback(false);
      }
    } catch (err) {
      console.error('Error issuing wifi code:', err);
      alert('خطأ في الاتصال بالسيرفر');
      playAudioFeedback(false);
    } finally {
      if (btnSubmit) {
        btnSubmit.disabled = false;
        btnSubmit.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg> سحب وإصدار الكود الآن 📶`;
      }
    }
  };

  window.copyGuestWifiCode = function () {
    if (!lastIssuedWifiCode) return;
    navigator.clipboard.writeText(lastIssuedWifiCode).then(() => {
      const btn = document.getElementById('btnCopyWifi');
      if (btn) {
        btn.textContent = '✅ تم النسخ!';
        btn.classList.add('copied');
        setTimeout(() => {
          btn.textContent = '📋 نسخ الكود';
          btn.classList.remove('copied');
        }, 2000);
      }
    }).catch(() => {
      alert(`كود الواي فاي: ${lastIssuedWifiCode}`);
    });
  };

  window.reprintGuestWifiReceipt = async function () {
    if (!lastIssuedWifiCode) return;
    try {
      await fetch('/api/wifi/reprint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: lastIssuedWifiCode,
          note: lastIssuedWifiNote,
          customerId: lastIssuedWifiCustomerId
        })
      });
      alert('✅ تم إرسال أمر إعادة الطباعة إلى الطابعة!');
    } catch (e) {
      console.error(e);
    }
  };

  window.issueAnotherGuestWifi = function () {
    const formSection = document.getElementById('wifiModalFormSection');
    const resultSection = document.getElementById('wifiModalResultSection');

    if (formSection) formSection.classList.remove('hidden');
    if (resultSection) resultSection.classList.add('hidden');
    switchWifiRecipientMode(currentWifiRecipientMode);
    updateWifiPoolCount();
  };

  // Live Timer Interval (Updates live counter & cost every 5 seconds)
  setInterval(() => {
    // 1. If currently viewed customer is checked in, update live stay duration & cost
    if (currentCustomer && currentCustomer.inSpace) {
      const rate = Number(currentCustomer.hourlyRate) || globalHourlyRate;
      const dur = calculateLiveDuration(currentCustomer.checkInTimestamp);
      const stayDurEl = document.getElementById('custLiveStayDuration');
      if (stayDurEl) stayDurEl.textContent = dur;
      const totalCards = Math.max(1, Number(currentCustomer.wifiCardsCount) || 1);
      const extraCards = Math.max(0, totalCards - 1);
      const wifiFee = extraCards * 5;
      const orders = Array.isArray(currentCustomer.orders) ? currentCustomer.orders : [];
      const costEl = document.getElementById('custLiveStayCost');
      if (costEl) costEl.textContent = calculateLiveCost(currentCustomer.checkInTimestamp, rate, totalCards, orders);
      const stayRateEl = document.getElementById('custLiveStayRate');
      const extraNote = extraCards > 0 ? ` + ${wifiFee}ج (${extraCards} كارت إضافي)` : ' + كارت 2GB مجاناً';
      if (stayRateEl) stayRateEl.textContent = `بمعدل ${rate} EGP/ساعة${extraNote}`;
      if (custCheckInStatus) {
        const liveCost = calculateLiveCost(currentCustomer.checkInTimestamp, rate, totalCards, orders);
        custCheckInStatus.textContent = `🟢 مسجل دخول (منذ ${currentCustomer.checkInTime || 'الآن'} — مرّ ${dur} • التكلفة: ${liveCost})`;
      }

      // Update live discount settlement bar
      if (typeof window.handleCardDiscountChange === 'function') {
        window.handleCardDiscountChange();
      }
    }

    // 2. Update roster table duration and cost badges
    document.querySelectorAll('.roster-duration').forEach(el => {
      const ts = el.getAttribute('data-timestamp');
      const rate = el.getAttribute('data-rate') || globalHourlyRate;
      const wifiCount = Number(el.getAttribute('data-wificount')) || 1;
      const ordersTotal = Number(el.getAttribute('data-orders-total')) || 0;
      if (ts) {
        el.textContent = `⏱️ ${calculateLiveDuration(ts)} • ${calculateLiveCost(ts, rate, wifiCount, ordersTotal)}`;
      }
    });
  }, 5000);

  // 11. GLOBAL HARDWARE SCANNER KEYBOARD INTERCEPTOR
  document.addEventListener('keydown', (e) => {
    // Don't intercept when user is typing in form fields or modals are open
    const openModal = document.querySelector('.modal-overlay:not(.hidden)');
    if (openModal) {
      if (e.key === 'Escape') {
        const id = openModal.id;
        if (id === 'checkInModal' && typeof window.closeCheckInModal === 'function') window.closeCheckInModal();
        else if (id === 'checkOutModal' && typeof window.closeCheckOutModal === 'function') window.closeCheckOutModal();
        else if (id === 'addUserModal' && typeof window.closeAddUserModal === 'function') window.closeAddUserModal();
        else if (id === 'editUserModal' && typeof window.closeEditUserModal === 'function') window.closeEditUserModal();
        else if (id === 'guestWifiModal' && typeof window.closeGuestWifiModal === 'function') window.closeGuestWifiModal();
        else if (id === 'addOrderModal' && typeof window.closeAddOrderModal === 'function') window.closeAddOrderModal();
        else if (id === 'receiptModal' && typeof window.closeReceiptModal === 'function') window.closeReceiptModal();
        else if (id === 'qrModal' && typeof window.closeQrModal === 'function') window.closeQrModal();
        syncBodyModalLock();
      }
      return; // Let normal typing work in modal forms
    }

    const activeEl = document.activeElement;
    if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT')) {
      return;
    }

    const now = Date.now();
    const diff = now - lastKeyTime;
    lastKeyTime = now;

    if (diff > 100 && e.key !== 'Enter' && e.key !== 'Tab') {
      scannerBuffer = '';
    }

    if (e.key === 'Enter' || e.key === 'Tab') {
      if (scannerBuffer.length > 2) {
        e.preventDefault();
        const code = scannerBuffer.trim();
        scannerBuffer = '';
        if (qrModal && !qrModal.classList.contains('hidden')) {
          window.closeQrModal();
        }
        if (qrInput) qrInput.value = '';
        performQrSearch(code);
        return;
      }
    }

    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      scannerBuffer += e.key;

      if (debugVal) {
        debugVal.textContent = `Capturing Hardware Input: "${scannerBuffer}"`;
        debugVal.style.color = '#10b981';
      }

      clearTimeout(scannerTimer);
      scannerTimer = setTimeout(() => {
        if (scannerBuffer.length >= 5) {
          const code = scannerBuffer.trim();
          scannerBuffer = '';
          if (qrModal && !qrModal.classList.contains('hidden')) {
            window.closeQrModal();
          }
          if (qrInput) qrInput.value = '';
          performQrSearch(code);
        }
      }, 150);
    }
  });

  // Expose global functions
  window.loadCustomerRoster = loadCustomerRoster;

  window.simulateScan = async function (qrCode) {
    if (qrInput) qrInput.value = qrCode;
    await performQrSearch(qrCode);
    if (qrInput) qrInput.value = '';
    ensureInputFocus();
  };

  window.resetPOS = function () {
    hideCustomerDetails();
    setBannerState('idle', 'Waiting for Scan...', 'Scan a Barcode using your USB scanner to check in/out members.');
    if (qrInput) qrInput.value = '';
    if (debugVal) {
      debugVal.textContent = 'Waiting for USB Scanner keystrokes...';
      debugVal.style.color = 'var(--text-secondary)';
    }
    ensureInputFocus();
  };

  // Modal backdrop click-to-close handler and focus manager
  document.addEventListener('click', (e) => {
    // Backdrop click closes active modal
    if (e.target && e.target.classList && e.target.classList.contains('modal-overlay')) {
      const id = e.target.id;
      if (id === 'checkInModal' && typeof window.closeCheckInModal === 'function') window.closeCheckInModal();
      else if (id === 'checkOutModal' && typeof window.closeCheckOutModal === 'function') window.closeCheckOutModal();
      else if (id === 'customerDiscountModal' && typeof window.closeCustomerDiscountModal === 'function') window.closeCustomerDiscountModal();
      else if (id === 'addUserModal' && typeof window.closeAddUserModal === 'function') window.closeAddUserModal();
      else if (id === 'editUserModal' && typeof window.closeEditUserModal === 'function') window.closeEditUserModal();
      else if (id === 'guestWifiModal' && typeof window.closeGuestWifiModal === 'function') window.closeGuestWifiModal();
      else if (id === 'addOrderModal' && typeof window.closeAddOrderModal === 'function') window.closeAddOrderModal();
      else if (id === 'cancelOrderModal' && typeof window.closeCancelOrderModal === 'function') window.closeCancelOrderModal();
      else if (id === 'deleteCustomerModal' && typeof window.closeDeleteCustomerModal === 'function') window.closeDeleteCustomerModal();
      else if (id === 'receiptModal' && typeof window.closeReceiptModal === 'function') window.closeReceiptModal();
      else if (id === 'qrModal' && typeof window.closeQrModal === 'function') window.closeQrModal();
      else if (id === 'recordPaymentModal' && typeof window.closeRecordPaymentModal === 'function') window.closeRecordPaymentModal();
      else if (id === 'voidInvoiceModal' && typeof window.closeVoidInvoiceModal === 'function') window.closeVoidInvoiceModal();
      else if (id === 'cashDrawerOpModal' && typeof window.closeCashDrawerModal === 'function') window.closeCashDrawerModal();
      else if (id === 'cancelTreasuryOpModal' && typeof window.closeCancelTreasuryOpModal === 'function') window.closeCancelTreasuryOpModal();
      else if (id === 'addExpenseModal' && typeof window.closeAddExpenseModal === 'function') window.closeAddExpenseModal();
      else if (id === 'reopenClosingModal' && typeof window.closeReopenClosingModal === 'function') window.closeReopenClosingModal();
      else if (id === 'finTransactionDetailsModal' && typeof window.closeFinTransactionDetailsModal === 'function') window.closeFinTransactionDetailsModal();
      else if (id === 'cleanupTestModal' && typeof window.closeCleanupTestModal === 'function') window.closeCleanupTestModal();
      else if (id === 'scheduleEditorModal' && typeof window.closeScheduleEditorModal === 'function') window.closeScheduleEditorModal();
      else if (id === 'activatePricingModal' && typeof window.closeActivatePricingModal === 'function') window.closeActivatePricingModal();
      else {
        e.target.classList.add('hidden');
      }
      syncBodyModalLock();
      return;
    }

    // Keep focus on scanner input when clicking empty space (only in POS tab and when NO modal is open)
    const isInteractive = e.target.closest('button, input, a, table, select, textarea, .modal-card, .receipt-paper');
    const anyModalOpen = document.querySelector('.modal-overlay:not(.hidden)');
    if (!isInteractive && !anyModalOpen && (typeof currentActiveTab === 'undefined' || currentActiveTab === 'pos')) {
      ensureInputFocus();
    }
  });

  // Form submission handling
  if (scannerForm) {
    scannerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const scannedVal = qrInput.value.trim();
      if (!scannedVal) return;

      await performQrSearch(scannedVal);

      if (qrInput) qrInput.value = '';
      ensureInputFocus();
    });
  }

  // 12. Real-Time Server-Sent Events (SSE) Listener for Auto-Refresh without F5!
  function initSSE() {
    try {
      const evtSource = new EventSource('/api/events');
      evtSource.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);

          if (msg.type === 'customer-added' || msg.type === 'customer-deleted') {
            console.log(`⚡ Live SSE ${msg.type} Update:`, msg.data);
            if (msg.type === 'customer-deleted') {
              if (currentCustomer && msg.data && currentCustomer.id === msg.data.id) {
                hideCustomerDetails();
              }
              setBannerState('idle', `🗑️ تم حذف عميل من النظام`, `الكود (${msg.data ? msg.data.id : ''}) متاح الآن للاستخدام لعميل جديد`);
            } else if (msg.type === 'customer-added') {
              setBannerState('success', `✨ تم تسجيل عميل جديد: ${msg.data ? msg.data.name : ''}`, `الكود: ${msg.data ? msg.data.id : ''}`);
            }
            loadCustomerRoster();
            return;
          }

          if (msg.type === 'pricing_updated' || msg.type === 'pricing_scheduled' || msg.type === 'pricing_activation_cancelled') {
            console.log('⚡ Live SSE Pricing Event:', msg);
            fetchActivePricingVersion().then(() => {
              if (currentActiveTab === 'pricing') {
                loadPricingModule();
              }
              loadCustomerRoster();
            });
            return;
          }

          if (msg.type === 'global-rate-updated' && msg.globalHourlyRate) {
            console.log('⚡ Live SSE Global Rate Update:', msg.globalHourlyRate);
            globalHourlyRate = Number(msg.globalHourlyRate);
            localStorage.setItem('mixpoint_hourly_rate', globalHourlyRate);
            const rateInput = document.getElementById('globalDefaultRate');
            if (rateInput) rateInput.value = globalHourlyRate;
            const cardRateInput = document.getElementById('checkInHourlyRate');
            if (cardRateInput && currentCustomer && !currentCustomer.inSpace) {
              cardRateInput.value = globalHourlyRate;
              const matchingChip = document.querySelector(`#cardRateChips .btn-rate-chip[data-rate="${globalHourlyRate}"]`);
              selectCardRateChip(globalHourlyRate, matchingChip);
            }
            if (Array.isArray(allCustomersList)) {
              allCustomersList.forEach(c => {
                if (!c.inSpace) c.hourlyRate = globalHourlyRate;
              });
            }
            if (currentCustomer && !currentCustomer.inSpace) {
              currentCustomer.hourlyRate = globalHourlyRate;
            }
            loadCustomerRoster();
            return;
          }

          if (msg.type === 'financial-updated') {
            console.log('⚡ Live SSE Financial Update:', msg);
            if (typeof currentActiveTab !== 'undefined' && currentActiveTab === 'financials' && typeof window.loadFinancialLedger === 'function') {
              window.loadFinancialLedger();
            }
            return;
          }

          if (msg.type === 'attendance-update' && msg.data) {
            console.log('⚡ Live SSE Attendance Update Received:', msg.data);
            const cust = msg.data;

            // Re-render customer card if it matches
            if (currentCustomer && currentCustomer.id === cust.id) {
              renderCustomerDetails(cust);
            }

            // Auto reload attendance table in real-time
            loadCustomerRoster();
            if (typeof currentActiveTab !== 'undefined' && currentActiveTab === 'financials' && typeof window.loadFinancialLedger === 'function') {
              window.loadFinancialLedger();
            }
            playAudioFeedback(true);

            if (msg.action === 'order-added') {
              setBannerState('success', `☕ تم إضافة طلب: ${msg.order ? msg.order.name : ''} (${msg.order ? msg.order.price : ''}ج)`, `تم تحديث حساب العميل ${cust.name}`);
              return;
            }
            if (msg.action === 'order-deleted') {
              setBannerState('idle', `🗑️ تم حذف طلب من الحساب`, `تم تحديث حساب العميل ${cust.name}`);
              return;
            }
            if (msg.action === 'discount-updated') {
              const d = msg.discount !== undefined ? msg.discount : (cust.pendingDiscount || 0);
              setBannerState('success', d > 0 ? `🏷️ تم تفعيل خصم مسبق (${d} EGP) للعميل: ${cust.name}` : `🏷️ تم إلغاء الخصم المسبق للعميل: ${cust.name}`, `سيُحسب الخصم تلقائياً عند المغادرة`);
              return;
            }
            if (msg.action === 'wifi-issued') {
              setBannerState('success', `📶 تم إصدار كود واي فاي (${msg.wifiCode || ''})`, `للعميل: ${cust.name}`);
              return;
            }
            if (msg.action === 'customer-updated') {
              setBannerState('success', `✏️ تم تحديث بيانات العميل: ${cust.name}`, `الكود: ${cust.id}`);
              return;
            }
            if (msg.action === 'invoice-paid') {
              setBannerState('success', `💳 تم تسجيل سداد الفاتورة`, `العميل: ${cust.id || (msg.invoice && msg.invoice.customerId) || ''}`);
              return;
            }
            if (msg.action === 'invoice-voided') {
              setBannerState('idle', `⚠️ تم إلغاء الفاتورة وتسجيل قيد الإلغاء`, `العميل: ${cust.id || (msg.invoice && msg.invoice.customerId) || ''}`);
              return;
            }
            if (msg.action === 'pricing-repriced') {
              return;
            }

            if (cust.inSpace) {
              setBannerState('success', `🟢 تم تسجيل دخول العميل: ${cust.name}`, `وقت الدخول: ${cust.checkInTime}`);
            } else if (msg.action === 'check-out' || msg.checkoutSummary) {
              setBannerState('success', `🔴 تم تسجيل مغادرة العميل: ${cust.name}`, `تم إصدار وتوليد إيصال POS لخدمة الفرع!`);
              // Auto show Thermal Receipt Popup with guaranteed checkout summary
              const summary = msg.checkoutSummary || cust.lastCheckout;
              if (summary) {
                showReceiptModal(cust, summary.checkInTime, summary.durationText, summary.hourlyRate, summary.totalCost);
              } else {
                showReceiptModal(cust, cust.checkInTime || '10:00 AM');
              }
            }
          }
        } catch (e) {
          console.error('SSE JSON parse error:', e);
        }
      };
      evtSource.onerror = () => {
        console.warn('SSE Disconnected, waiting for server reconnect...');
      };
    } catch (e) {
      console.error('SSE Init error:', e);
    }
  }

  // ========================================================
  // BROWSER-BASED BARCODE SCANNER DETECTOR
  // Detects USB barcode scanner input directly in the browser
  // without needing any external hook (scanner-hook.cs/ps1).
  // Works by intercepting rapid keystrokes at document level.
  // ========================================================
  (function initBrowserScannerDetector() {
    const RAPID_MS = 55;         // Max ms between keystrokes to count as rapid
    const MIN_LENGTH = 5;        // Min chars for a valid barcode
    const MAX_STDDEV = 14;       // Max timing stddev (scanner is very uniform)
    const RESET_MS = 250;        // Gap before resetting buffer

    let scanBuffer = '';
    let intervals = [];
    let lastKeyTime = 0;
    let resetTimer = null;

    function resetScanState() {
      scanBuffer = '';
      intervals = [];
      lastKeyTime = 0;
    }

    function isLikelyScannerBurst() {
      if (scanBuffer.length < MIN_LENGTH) return false;
      if (intervals.length < 3) return false;

      // Compute mean and stddev of inter-key intervals
      let sum = 0;
      for (const v of intervals) sum += v;
      const mean = sum / intervals.length;

      let sqSum = 0;
      for (const v of intervals) sqSum += (v - mean) * (v - mean);
      const stddev = Math.sqrt(sqSum / intervals.length);

      const isScanner = stddev < MAX_STDDEV && mean < RAPID_MS;
      if (isScanner) {
        console.log(`[Browser Scanner] Detected barcode: "${scanBuffer}" (len=${scanBuffer.length}, mean=${mean.toFixed(1)}ms, stddev=${stddev.toFixed(1)}ms)`);
      }
      return isScanner;
    }

    document.addEventListener('keydown', (e) => {
      const now = performance.now();
      const diff = lastKeyTime > 0 ? (now - lastKeyTime) : 999;
      lastKeyTime = now;

      // Clear any pending reset timer
      if (resetTimer) { clearTimeout(resetTimer); resetTimer = null; }

      // If there's a long gap, reset state
      if (diff > RESET_MS) {
        resetScanState();
        lastKeyTime = now;
      }

      // Handle Enter key — decide if it's a barcode scan
      if (e.key === 'Enter') {
        if (isLikelyScannerBurst()) {
          const code = scanBuffer;
          resetScanState();

          // Prevent form submit / default Enter behavior
          e.preventDefault();
          e.stopImmediatePropagation();

          // Clear the qrInput if the scanner leaked chars into it
          if (qrInput) qrInput.value = '';

          // Dispatch the scanned barcode
          performQrSearch(code).then(() => {
            if (qrInput) qrInput.value = '';
            ensureInputFocus();
          });
          return;
        }
        // Normal Enter — reset and let it pass through
        resetScanState();
        return;
      }

      // Only track printable single characters
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (diff < RAPID_MS) {
          intervals.push(diff);
        }
        scanBuffer += e.key;

        // Set a reset timer in case no Enter follows
        resetTimer = setTimeout(resetScanState, RESET_MS);
      }
    }, true); // useCapture = true → fires BEFORE input field handlers
  })();

  // ==========================================================================
  // CLIENT LOGIC FOR ALL 5 NEW MODULES (Navigation, Analytics, History, etc.)
  // ==========================================================================

  let loadedHistoryCustId = null;
  let loadedHistoryData = null;

  // 1. Main Tab Switching with Global Scroll Policy & History Sync
  window.switchMainTab = function (tabName, options = {}) {
    if (!tabName) tabName = 'pos';
    if (tabName === currentActiveTab && !options.isPopState) return;

    if (window.ScrollManager) {
      window.ScrollManager.isTabSwitching = true;
      if (typeof window.ScrollManager.saveTabScroll === 'function') {
        window.ScrollManager.saveTabScroll(currentActiveTab);
      }
    }

    currentActiveTab = tabName;

    // 2. Sync browser history and URL hash
    if (!options.skipPushState) {
      if (window.location.hash !== '#' + tabName) {
        try {
          history.pushState({ tab: tabName }, '', '#' + tabName);
        } catch (e) { }
      }
    }

    // 3. Update tab buttons active classes
    document.querySelectorAll('.nav-tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });

    // 4. Toggle view panels
    const panels = {
      pos: document.getElementById('posTabContent'),
      pricing: document.getElementById('pricingTabContent'),
      analytics: document.getElementById('analyticsTabContent'),
      history: document.getElementById('historyTabContent'),
      financials: document.getElementById('financialsTabContent'),
      audit: document.getElementById('auditTabContent'),
      diagnostics: document.getElementById('diagnosticsTabContent'),
      tools: document.getElementById('toolsTabContent')
    };

    Object.entries(panels).forEach(([key, panel]) => {
      if (panel) {
        if (key === tabName) {
          panel.classList.remove('hidden');
        } else {
          panel.classList.add('hidden');
        }
      }
    });

    // 5. Apply intentional scroll restoration policy
    if (window.ScrollManager && typeof window.ScrollManager.applyTabScroll === 'function') {
      window.ScrollManager.applyTabScroll(tabName, options.isPopState);
    }

    // 6. Trigger tab data loaders
    if (tabName === 'pos') {
      const anyModalOpen = document.querySelector('.modal-overlay:not(.hidden)');
      if (!anyModalOpen) {
        ensureInputFocus();
      }
    } else if (tabName === 'pricing') {
      loadPricingModule();
    } else if (tabName === 'analytics') {
      loadAnalyticsDashboard();
    } else if (tabName === 'history') {
      if (currentCustomer && !loadedHistoryCustId) {
        viewCustomerHistory(currentCustomer.id);
      }
    } else if (tabName === 'financials') {
      loadFinancialLedger();
    } else if (tabName === 'audit') {
      loadAuditLogs();
    } else if (tabName === 'diagnostics') {
      loadDiagnostics();
      runHealthCheck();
    } else if (tabName === 'tools') {
      previewTestDataCounts();
    }

    // Allow browser DOM reflow and synthetic scroll events to settle before re-enabling scroll listener
    setTimeout(() => {
      if (window.ScrollManager) {
        window.ScrollManager.isTabSwitching = false;
      }
    }, 120);
  };

  // Date formatting helpers for Arabic UI
  function formatUiDateTime(isoStr) {
    if (!isoStr) return '--';
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return isoStr;
    return d.toLocaleString('ar-EG', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });
  }

  function formatUiDateOnly(isoStr) {
    if (!isoStr) return '--';
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return isoStr;
    return d.toLocaleDateString('ar-EG', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
  }

  // 2. Customer History Logic
  window.updateCustomerHistoryDropdown = function (customers) {
    const select = document.getElementById('custHistorySelect');
    if (!select) return;
    const currentVal = select.value;
    select.innerHTML = '<option value="">-- اختر عميلاً لعرض سجله --</option>' +
      customers.map(c => `<option value="${c.id}" ${c.id === currentVal ? 'selected' : ''}>${c.name} (${c.id}) - ${c.phone}</option>`).join('');
  };

  window.filterHistoryCustomerSelect = function () {
    const input = document.getElementById('custHistorySearchInput');
    const select = document.getElementById('custHistorySelect');
    if (!input || !select) return;
    const query = input.value.trim().toLowerCase();
    if (!query) {
      updateCustomerHistoryDropdown(allCustomersList);
      return;
    }
    const filtered = allCustomersList.filter(c =>
      c.name.toLowerCase().includes(query) ||
      c.id.toLowerCase().includes(query) ||
      (c.phone && c.phone.includes(query))
    );
    select.innerHTML = '<option value="">-- نتائج البحث (' + filtered.length + ') --</option>' +
      filtered.map(c => `<option value="${c.id}">${c.name} (${c.id}) - ${c.phone}</option>`).join('');
    if (filtered.length === 1) {
      select.value = filtered[0].id;
      onSelectCustomerHistory(filtered[0].id);
    }
  };

  window.onSelectCustomerHistory = function (custId) {
    if (custId) {
      viewCustomerHistory(custId);
    }
  };

  window.loadSelectedCustomerHistory = function () {
    const select = document.getElementById('custHistorySelect');
    if (select && select.value) {
      viewCustomerHistory(select.value);
    }
  };

  window.viewCurrentCustomerHistory = function () {
    if (currentCustomer && currentCustomer.id) {
      viewCustomerHistory(currentCustomer.id);
    } else {
      switchMainTab('history');
    }
  };

  window.viewCustomerHistory = async function (customerId) {
    if (!customerId) return;
    switchMainTab('history');

    const select = document.getElementById('custHistorySelect');
    if (select) select.value = customerId;

    const hero = document.getElementById('custHistoryHero');
    const details = document.getElementById('custHistoryDetailsCard');
    const emptyState = document.getElementById('custHistoryEmptyState');

    try {
      const res = await fetch(`/api/customers/${encodeURIComponent(customerId)}/history`);
      const result = await res.json();

      if (!result.success || !result.data) {
        alert(result.error || 'تعذر تحميل سجل العميل');
        return;
      }

      loadedHistoryCustId = customerId;
      loadedHistoryData = result.data;
      renderCustomerHistory(result.data);

      if (hero) hero.classList.remove('hidden');
      if (details) details.classList.remove('hidden');
      if (emptyState) emptyState.classList.add('hidden');
    } catch (err) {
      console.error('Customer history fetch error:', err);
      alert('خطأ في الاتصال بالخادم أثناء جلب سجل العميل');
    }
  };

  function renderCustomerHistory(data) {
    const c = data.customer || {};
    const a = data.analytics || {};

    const nameEl = document.getElementById('historyCustName');
    const badgeEl = document.getElementById('historyCustBadge');
    const rateEl = document.getElementById('historyCustRate');
    const avatarEl = document.getElementById('historyCustAvatar');
    const phoneEl = document.getElementById('historyCustPhone');
    const regEl = document.getElementById('historyCustRegDate');
    const firstEl = document.getElementById('historyCustFirstVisit');
    const lastEl = document.getElementById('historyCustLastVisit');

    if (nameEl) nameEl.textContent = c.name || '--';
    if (badgeEl) badgeEl.textContent = c.id || '--';
    if (rateEl) rateEl.textContent = `${c.hourlyRate || 25} EGP/ساعة`;
    if (phoneEl) phoneEl.textContent = c.phone || '--';
    if (regEl) regEl.textContent = formatUiDateOnly(c.registrationDate || c.createdAt);
    if (firstEl) firstEl.textContent = a.firstVisit ? formatUiDateTime(a.firstVisit) : 'لم يسجل دخول بعد';
    if (lastEl) lastEl.textContent = a.lastVisit ? formatUiDateTime(a.lastVisit) : '--';
    if (avatarEl) {
      avatarEl.textContent = (c.name || 'MP').split(' ').map(n => n[0]).slice(0, 2).join('').toUpperCase();
    }

    // KPIs
    document.getElementById('histVisitsCount').textContent = a.completedVisits || 0;
    document.getElementById('histDaysCount').textContent = `${a.calendarDaysVisited || 0} أيام مختلفة`;
    document.getElementById('histTotalHours').textContent = `${(a.totalMinutesSpent / 60 || 0).toFixed(1)} ساعة`;
    document.getElementById('histAvgSession').textContent = `متوسط: ${a.averageVisitDurationMinutes || 0} دقيقة`;
    document.getElementById('histTotalBilled').textContent = `${(a.totalBilledRevenue || 0).toFixed(2)} EGP`;
    document.getElementById('histOrdersSpent').textContent = `مشروبات: ${(a.ordersTotalSpent || 0).toFixed(2)} EGP`;
    document.getElementById('histTotalPaid').textContent = `${(a.totalPaidAmount || 0).toFixed(2)} EGP`;
    document.getElementById('histBalance').textContent = `الرصيد: ${c.balance || 0} EGP`;
    document.getElementById('histWifiCount').textContent = a.totalVouchersIssued || 0;

    const favProd = a.mostFrequentProduct;
    document.getElementById('histFavoriteProduct').textContent = favProd ? favProd.item : 'لا يوجد';
    document.getElementById('histFavoriteCount').textContent = favProd ? `${favProd.count} مرات (${favProd.totalAmount} EGP)` : '0 مرات';

    // Sub-counts
    const countSessionsEl = document.getElementById('countSubSessions');
    const countOrdersEl = document.getElementById('countSubOrders');
    if (countSessionsEl) countSessionsEl.textContent = (data.sessions || []).length;
    if (countOrdersEl) countOrdersEl.textContent = (data.orders || []).length;

    // Sessions Table
    const sessionsTbody = document.getElementById('custHistorySessionsTbody');
    if (sessionsTbody) {
      if (!data.sessions || data.sessions.length === 0) {
        sessionsTbody.innerHTML = '<tr><td colspan="12" class="loading-cell">لا توجد زيارات سابقة مسجلة لهذا العميل</td></tr>';
      } else {
        sessionsTbody.innerHTML = data.sessions.map(s => `
          <tr>
            <td><code>${s.id}</code></td>
            <td>${formatUiDateTime(s.checkInTimestamp)}</td>
            <td>${s.checkOutTimestamp ? formatUiDateTime(s.checkOutTimestamp) : '<span class="badge badge-in">نشطة الآن</span>'}</td>
            <td>${s.durationMinutes || 0} دقيقة</td>
            <td>${s.hourlyRate || 25} ج/س</td>
            <td>${(s.timeCost || 0).toFixed(2)}</td>
            <td>${(s.wifiCharges || 0).toFixed(2)}</td>
            <td>${(s.orderCharges || 0).toFixed(2)}</td>
            <td><strong>${(s.finalBilledAmount || 0).toFixed(2)} EGP</strong></td>
            <td>${(s.paidAmount || 0).toFixed(2)} EGP</td>
            <td>
              <span class="badge ${s.status === 'completed' ? 'badge-active' : (s.status === 'active' ? 'badge-in' : 'badge-void')}">
                ${s.status === 'completed' ? 'مكتملة' : (s.status === 'active' ? 'نشطة' : s.status)}
              </span>
            </td>
            <td>${s.invoiceId ? `<code>${s.invoiceId}</code> <button type="button" class="btn-sm btn-secondary" onclick="previewHistoricalReceiptModal('${s.invoiceId}')" title="معاينة وطباعة الإيصال" style="margin-right: 4px; padding: 1px 6px;">🖨️</button>` : '--'}</td>
          </tr>
        `).join('');
      }
    }

    // Orders Table
    const ordersTbody = document.getElementById('custHistoryOrdersTbody');
    if (ordersTbody) {
      if (!data.orders || data.orders.length === 0) {
        ordersTbody.innerHTML = '<tr><td colspan="5" class="loading-cell">لا توجد طلبات مسجلة</td></tr>';
      } else {
        ordersTbody.innerHTML = data.orders.map(o => `
          <tr>
            <td><code>${o.id}</code></td>
            <td><strong>${o.item || o.name || '--'}</strong></td>
            <td>${(o.price || 0).toFixed(2)} EGP</td>
            <td>${formatUiDateTime(o.timestamp || o.createdAt)}</td>
            <td>${o.sessionId ? `<code>${o.sessionId}</code>` : 'طلب حر'}</td>
          </tr>
        `).join('');
      }
    }

    // Timeline
    const timelineWrap = document.getElementById('custTimelineContainer');
    if (timelineWrap) {
      if (!data.timeline || data.timeline.length === 0) {
        timelineWrap.innerHTML = '<div class="timeline-empty">لا توجد أحداث موثقة في التايم لاين</div>';
      } else {
        timelineWrap.innerHTML = data.timeline.map(e => `
          <div class="timeline-item">
            <span class="timeline-time">${formatUiDateTime(e.timestamp)} &bull; ${e.action}</span>
            <span class="timeline-title">${e.description || e.action}</span>
            <span class="timeline-desc">الفئة: <strong>${e.category}</strong> &bull; المنفذ: <code>${e.operator || 'local-system'}</code></span>
          </div>
        `).join('');
      }
    }
  }

  window.switchCustSubTab = function (subTab) {
    document.querySelectorAll('#custHistoryDetailsCard .sub-tab-btn').forEach((btn, idx) => {
      const tabs = ['sessions', 'orders', 'timeline'];
      btn.classList.toggle('active', tabs[idx] === subTab);
    });
    const subSessions = document.getElementById('custSubSessions');
    const subOrders = document.getElementById('custSubOrders');
    const subTimeline = document.getElementById('custSubTimeline');
    if (subSessions) subSessions.classList.toggle('hidden', subTab !== 'sessions');
    if (subOrders) subOrders.classList.toggle('hidden', subTab !== 'orders');
    if (subTimeline) subTimeline.classList.toggle('hidden', subTab !== 'timeline');
  };

  window.switchToCustomerInPos = function () {
    if (loadedHistoryCustId) {
      switchMainTab('pos');
      const input = document.getElementById('qrInput');
      if (input) {
        input.value = loadedHistoryCustId;
        performQrSearch(loadedHistoryCustId);
      }
    }
  };

  window.exportCustomerHistoryJson = function () {
    if (!loadedHistoryData) return;
    const blob = new Blob([JSON.stringify(loadedHistoryData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `customer_history_${loadedHistoryCustId}_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // 3. Business Analytics Dashboard Logic
  window.loadAnalyticsDashboard = async function () {
    const rangeSelect = document.getElementById('analyticsRangeSelect');
    const excludeTestCheck = document.getElementById('analyticsExcludeTest');
    const range = rangeSelect ? rangeSelect.value : 'today';
    const excludeTest = excludeTestCheck ? (excludeTestCheck.checked ? 1 : 0) : 1;

    try {
      const res = await fetch(`/api/analytics/overview?range=${range}&excludeTest=${excludeTest}`);
      const result = await res.json();
      if (!result.success || !result.data) {
        console.error('Analytics load error:', result);
        return;
      }
      renderAnalyticsData(result.data);
    } catch (err) {
      console.error('Failed to load analytics:', err);
    }
  };

  function renderAnalyticsData(data) {
    const b = data.businessOverview || {};
    const t = data.timeAnalysis || {};
    const p = data.productAnalysis || {};
    const c = data.customerAnalysis || {};
    const diag = data.dataIntegrity || {};

    // KPIs
    document.getElementById('kpiTotalBilled').textContent = `${(b.totalBilledRevenue || 0).toFixed(2)} EGP`;
    document.getElementById('kpiBilledVsPaid').textContent = `محصل: ${(b.totalPaidRevenue || 0).toFixed(2)} EGP`;
    document.getElementById('kpiTotalPaid').textContent = `${(b.totalPaidRevenue || 0).toFixed(2)} EGP`;
    document.getElementById('kpiOutstanding').textContent = `معلق: ${(b.totalOutstandingRevenue || 0).toFixed(2)} EGP`;
    document.getElementById('kpiCompletedVisits').textContent = b.completedVisits || 0;
    document.getElementById('kpiUniqueCusts').textContent = `${b.uniqueCustomers || 0} عملاء مميزين`;
    document.getElementById('kpiAvgDuration').textContent = `${b.averageDurationMinutes || 0} دقيقة`;
    document.getElementById('kpiAvgHours').textContent = `${(b.averageDurationMinutes / 60 || 0).toFixed(1)} ساعة`;
    document.getElementById('kpiAvgInvoice').textContent = `${(b.averageInvoiceValue || 0).toFixed(2)} EGP`;
    document.getElementById('kpiInvoicesCount').textContent = `من ${b.totalInvoices || 0} فواتير`;
    document.getElementById('kpiActiveSessions').textContent = b.activeSessionsNow || 0;
    document.getElementById('kpiOrdersRevenue').textContent = `${(p.totalOrdersBilled || 0).toFixed(2)} EGP`;
    document.getElementById('kpiOrdersCount').textContent = `${p.totalOrdersCount || 0} طلب مباع`;
    document.getElementById('kpiWifiVouchers').textContent = b.wifiVouchersIssued || 0;
    document.getElementById('kpiWifiRevenue').textContent = `قيمة: ${(b.wifiChargesTotal || 0).toFixed(2)} EGP`;

    // Daily breakdown table
    const dailyTbody = document.getElementById('analyticsDailyTableBody');
    if (dailyTbody) {
      const days = t.revenueByDay || [];
      if (days.length === 0) {
        dailyTbody.innerHTML = '<tr><td colspan="4" class="loading-cell">لا توجد حركات في هذه الفترة</td></tr>';
      } else {
        dailyTbody.innerHTML = days.map(d => `
          <tr>
            <td><strong>${d.date}</strong></td>
            <td>${d.visits} زيارة</td>
            <td>${(d.billed || 0).toFixed(2)} EGP</td>
            <td>${(d.paid || 0).toFixed(2)} EGP</td>
          </tr>
        `).join('');
      }
    }

    // Hourly Histogram Bars
    const hourlyBarsContainer = document.getElementById('hourlyBarsContainer');
    if (hourlyBarsContainer) {
      const hours = t.visitsByHour || [];
      const maxCount = Math.max(1, ...hours.map(h => h.count || 0));
      hourlyBarsContainer.innerHTML = hours.map(h => {
        const heightPct = Math.round(((h.count || 0) / maxCount) * 100);
        return `
          <div class="hourly-bar-col" title="الساعة ${h.hour}:00 - عدد الدخول: ${h.count}">
            <div class="hourly-bar" style="height: ${Math.max(4, heightPct)}%;"></div>
            <span class="hourly-label">${h.hour}</span>
          </div>
        `;
      }).join('');
    }

    // Top Products
    const prodTbody = document.getElementById('analyticsProductsTableBody');
    if (prodTbody) {
      const items = p.topOrderedItems || [];
      if (items.length === 0) {
        prodTbody.innerHTML = '<tr><td colspan="3" class="loading-cell">لا توجد مبيعات طلبات في هذه الفترة</td></tr>';
      } else {
        prodTbody.innerHTML = items.map(item => `
          <tr>
            <td><strong>${item.item}</strong></td>
            <td>${item.quantity}</td>
            <td>${(item.totalBilled || 0).toFixed(2)} EGP</td>
          </tr>
        `).join('');
      }
    }

    // Customer Leaderboard
    const custTbody = document.getElementById('analyticsCustomersTableBody');
    if (custTbody) {
      const topVisitors = c.mostFrequentVisitors || [];
      if (topVisitors.length === 0) {
        custTbody.innerHTML = '<tr><td colspan="4" class="loading-cell">لا توجد سجلات عملاء في هذه الفترة</td></tr>';
      } else {
        custTbody.innerHTML = topVisitors.map(v => `
          <tr>
            <td><a href="javascript:void(0)" onclick="viewCustomerHistory('${v.id}')"><strong>${v.name}</strong> (${v.id})</a></td>
            <td>${v.phone || '--'}</td>
            <td>${v.visits} زيارة</td>
            <td>${(v.totalBilled || 0).toFixed(2)} EGP</td>
          </tr>
        `).join('');
      }
    }

    // Integrity Diagnostics
    const openSessionsEl = document.getElementById('integOpenSessionsCount');
    const orphanInvoicesEl = document.getElementById('integOrphanInvoicesCount');
    const unbalancedEl = document.getElementById('integUnbalancedCount');
    const statusBadge = document.getElementById('integrityStatusBadge');

    const openCount = (diag.staleOpenSessions || []).length;
    const orphanCount = (diag.orphanInvoices || []).length;
    const unbalancedCount = (diag.unbalancedTransactions || []).length;

    if (openSessionsEl) openSessionsEl.textContent = `${openCount} جلسات قديمة معلقة`;
    if (orphanInvoicesEl) orphanInvoicesEl.textContent = `${orphanCount} فواتير شاذة`;
    if (unbalancedEl) unbalancedEl.textContent = `${unbalancedCount} قيود غير متوازنة`;

    if (statusBadge) {
      if (openCount === 0 && orphanCount === 0 && unbalancedCount === 0) {
        statusBadge.textContent = 'فحص سليم 100%';
        statusBadge.className = 'card-badge badge-paid';
      } else {
        statusBadge.textContent = `تنبيه: ${openCount + orphanCount + unbalancedCount} ملاحظات`;
        statusBadge.className = 'card-badge badge-partial';
      }
    }
  }

  // 4. Advanced Financial Dashboard, Cash Drawer, Analytics & Ledger Logic
  let finSearchTimeout = null;
  let dfSearchTimeout = null;
  let cachedFinDashboardData = null;
  let currentFinTrendMode = 'day';
  let currentFinInvoicesPage = 1;
  const FIN_INVOICES_PER_PAGE = 50;
  let currentDrawerExpectedCash = 0;
  let currentClosingExpectedCash = 0;

  function getLocalTodayDateStr() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatEgp(val) {
    const n = Number(val) || 0;
    return `${n.toFixed(2)} EGP`;
  }

  function formatPaymentMethodBadge(method) {
    const m = String(method || '').toLowerCase();
    if (m === 'cash') return '<span class="badge badge-paid">💵 كاش</span>';
    if (m === 'instapay') return '<span class="badge badge-cyan">⚡ إنستا باي</span>';
    if (m === 'bank_transfer') return '<span class="badge" style="background:rgba(59,130,246,0.18); color:#60a5fa; border:1px solid rgba(59,130,246,0.3);">🏛️ تحويل بنكي</span>';
    if (m === 'vodafone_cash') return '<span class="badge badge-partial">📱 فودافون كاش</span>';
    if (m === 'card') return '<span class="badge" style="background:rgba(168,85,247,0.18); color:#c084fc; border:1px solid rgba(168,85,247,0.3);">💳 بطاقة بنكية</span>';
    if (m === 'balance') return '<span class="badge">🪙 رصيد العميل</span>';
    if (m === 'split') return '<span class="badge badge-cyan">🔀 دفع مقسم (Split)</span>';
    if (m === 'other') return '<span class="badge">🌐 طرق أخرى</span>';
    return '<span class="badge badge-unpaid">❓ غير مصنف</span>';
  }

  window.debounceFinSearch = function () {
    clearTimeout(finSearchTimeout);
    finSearchTimeout = setTimeout(() => {
      currentFinInvoicesPage = 1;
      loadFinancialLedger();
    }, 300);
  };

  window.debounceDrinksFoodSearch = function () {
    clearTimeout(dfSearchTimeout);
    dfSearchTimeout = setTimeout(() => {
      loadDrinksFoodAnalyticsSection();
    }, 280);
  };

  window.selectFinQuickRange = function (rangeKey) {
    const sel = document.getElementById('finRangeSelect');
    if (sel) sel.value = rangeKey;
    onFinRangeSelectChange();
  };

  window.onFinRangeSelectChange = function () {
    const sel = document.getElementById('finRangeSelect');
    const range = sel ? sel.value : 'today';
    const customDateGroup = document.getElementById('finCustomDateGroup');
    const customRangeGroup = document.getElementById('finCustomRangeGroup');
    const customDateInput = document.getElementById('finCustomDateInput');
    const startInput = document.getElementById('finStartDateInput');
    const endInput = document.getElementById('finEndDateInput');

    const todayStr = getLocalTodayDateStr();
    if (customDateGroup) customDateGroup.classList.toggle('hidden', range !== 'customDate');
    if (customRangeGroup) customRangeGroup.classList.toggle('hidden', range !== 'customRange');

    if (range === 'customDate' && customDateInput && !customDateInput.value) {
      customDateInput.value = todayStr;
    }
    if (range === 'customRange') {
      if (startInput && !startInput.value) startInput.value = todayStr;
      if (endInput && !endInput.value) endInput.value = todayStr;
    }

    document.querySelectorAll('#finPeriodPills .fin-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.range === range);
    });

    currentFinInvoicesPage = 1;
    loadFinancialLedger();
  };

  window.switchFinSection = function (sectionKey) {
    let activeKey = sectionKey || 'overview';
    if (activeKey === 'all') activeKey = 'overview';
    if (activeKey === 'payments_categories') activeKey = 'payment_methods';
    if (activeKey === 'charts') activeKey = 'analytics';
    if (activeKey === 'transactions') activeKey = 'invoices_payments';

    document.querySelectorAll('#finModuleNav .fin-mod-btn').forEach(btn => {
      const bSec = btn.dataset.section;
      btn.classList.toggle('active', bSec === activeKey || bSec === sectionKey);
    });

    const secOverview = document.getElementById('finSecOverview');
    const secPaymentMethods = document.getElementById('finSecPaymentMethods');
    const secPaymentsAndCategories = document.getElementById('finSecPaymentsAndCategories');
    const secCashDrawer = document.getElementById('finSecCashDrawer');
    const secDrinksFood = document.getElementById('finSecDrinksFood');
    const secExpenses = document.getElementById('finSecExpenses');
    const secReconciliation = document.getElementById('finSecReconciliation');
    const secDailyClosing = document.getElementById('finSecDailyClosing');
    const secCharts = document.getElementById('finSecCharts');
    const secTransactions = document.getElementById('finSecTransactions');

    // Progressive disclosure: hide all sections first
    [secOverview, secPaymentMethods, secPaymentsAndCategories, secCashDrawer, secDrinksFood, secExpenses, secReconciliation, secDailyClosing, secCharts, secTransactions].forEach(el => {
      if (el) el.classList.add('hidden');
    });

    if (activeKey === 'overview') {
      if (secOverview) secOverview.classList.remove('hidden');
    } else if (activeKey === 'payment_methods') {
      if (secPaymentMethods) secPaymentMethods.classList.remove('hidden');
      if (secPaymentsAndCategories) secPaymentsAndCategories.classList.remove('hidden');
    } else if (activeKey === 'cash_drawer') {
      if (secCashDrawer) secCashDrawer.classList.remove('hidden');
      if (typeof loadCashDrawerSection === 'function') loadCashDrawerSection();
    } else if (activeKey === 'drinks_food') {
      if (secDrinksFood) secDrinksFood.classList.remove('hidden');
      if (typeof loadDrinksFoodAnalyticsSection === 'function') loadDrinksFoodAnalyticsSection();
    } else if (activeKey === 'expenses') {
      if (secExpenses) secExpenses.classList.remove('hidden');
    } else if (activeKey === 'reconciliation') {
      if (secReconciliation) secReconciliation.classList.remove('hidden');
      if (typeof loadFinancialReconciliationSection === 'function') loadFinancialReconciliationSection();
    } else if (activeKey === 'daily_closing') {
      if (secDailyClosing) secDailyClosing.classList.remove('hidden');
      if (typeof loadDailyClosingPreview === 'function') loadDailyClosingPreview();
    } else if (activeKey === 'invoices_payments') {
      if (secTransactions) {
        secTransactions.classList.remove('hidden');
        if (typeof switchFinSubTab === 'function') switchFinSubTab('invoices');
      }
    } else if (activeKey === 'general_ledger') {
      if (secTransactions) {
        secTransactions.classList.remove('hidden');
        if (typeof switchFinSubTab === 'function') switchFinSubTab('ledger');
      }
    } else if (activeKey === 'analytics') {
      if (secCharts) secCharts.classList.remove('hidden');
    } else {
      if (secOverview) secOverview.classList.remove('hidden');
    }
  };

  function getActiveFinQueryParams() {
    const range = document.getElementById('finRangeSelect')?.value || 'today';
    const customDate = document.getElementById('finCustomDateInput')?.value || '';
    const startDate = document.getElementById('finStartDateInput')?.value || '';
    const endDate = document.getElementById('finEndDateInput')?.value || '';
    const status = document.getElementById('finStatusSelect')?.value || 'all';
    const paymentMethod = document.getElementById('finMethodFilterSelect')?.value || 'all';
    const search = document.getElementById('finSearchInput')?.value?.trim() || '';
    const excludeTest = document.getElementById('finExcludeTest')?.checked ? 1 : 0;
    const transactionType = document.getElementById('finTxTypeFilter')?.value || 'all';
    const drawerDate = document.getElementById('finDrawerDateInput')?.value || (range === 'customDate' && customDate ? customDate : getLocalTodayDateStr());
    const closingDate = document.getElementById('closingBusinessDateInput')?.value || drawerDate;

    const params = new URLSearchParams({
      range,
      status,
      paymentMethod,
      search,
      excludeTest: String(excludeTest),
      transactionType,
      businessDate: closingDate
    });
    if (customDate) params.set('customDate', customDate);
    if (startDate) params.set('startDate', startDate);
    if (endDate) params.set('endDate', endDate);
    return {
      params,
      range,
      customDate,
      startDate,
      endDate,
      status,
      paymentMethod,
      search,
      excludeTest,
      transactionType,
      drawerDate,
      closingDate
    };
  }

  window.loadFinancialLedger = async function () {
    const isSwitching = window.ScrollManager && window.ScrollManager.isTabSwitching;
    const currentScrollY = isSwitching ? 0 : (window.scrollY || document.documentElement.scrollTop || 0);

    // Ensure default dates on date inputs
    const todayStr = getLocalTodayDateStr();
    const drawerDateInput = document.getElementById('finDrawerDateInput');
    if (drawerDateInput && !drawerDateInput.value) drawerDateInput.value = todayStr;
    const closingDateInput = document.getElementById('closingBusinessDateInput');
    if (closingDateInput && !closingDateInput.value) closingDateInput.value = todayStr;

    const q = getActiveFinQueryParams();

    try {
      const dashRes = await fetch(`/api/financial/dashboard?${q.params.toString()}`);
      const dashJson = await dashRes.json();

      if (dashJson.success && dashJson.data) {
        cachedFinDashboardData = dashJson.data;
        const d = dashJson.data;
        const s = d.summary || {};

        // Update Period Badge
        const periodBadge = document.getElementById('finActivePeriodBadge');
        if (periodBadge && d.dateFilter) {
          periodBadge.textContent = d.dateFilter.labelAr || q.range;
        }

        // 1. Update 9 Executive KPI Cards
        const billedEl = document.getElementById('finKpiBilled');
        const paidEl = document.getElementById('finKpiPaid');
        const collectedSubEl = document.getElementById('finKpiCollectedSub');
        const cashEl = document.getElementById('finKpiCash');
        const cashSubEl = document.getElementById('finKpiCashSub');
        const instapayEl = document.getElementById('finKpiInstapay');
        const instapaySubEl = document.getElementById('finKpiInstapaySub');
        const otherEl = document.getElementById('finKpiOtherMethods');
        const otherSubEl = document.getElementById('finKpiOtherMethodsSub');
        const outEl = document.getElementById('finKpiOutstanding');
        const outSubEl = document.getElementById('finKpiOutstandingSub');
        const voidEl = document.getElementById('finKpiVoided');
        const voidSubEl = document.getElementById('finKpiVoidedSub');
        const expEl = document.getElementById('finKpiExpenses');
        const expSubEl = document.getElementById('finKpiExpensesSub');
        const netEl = document.getElementById('finKpiNetRevenue');
        const netSubEl = document.getElementById('finKpiNetRevenueSub');
        const countEl = document.getElementById('finKpiCount');
        const avgEl = document.getElementById('finKpiAvg');

        if (billedEl) billedEl.textContent = formatEgp(s.totalRevenue ?? s.totalBilled);
        if (paidEl) paidEl.textContent = formatEgp(s.netCollected ?? s.totalPaid);
        if (collectedSubEl) {
          collectedSubEl.textContent = `إجمالي التحصيل: ${formatEgp(s.totalCollected ?? s.totalPaid)} | مرتجعات: ${formatEgp(s.totalRefunded)}`;
        }
        if (cashEl) cashEl.textContent = formatEgp(s.cashRevenue);
        if (cashSubEl) {
          const cashBk = s.paymentBreakdown?.cash || {};
          cashSubEl.textContent = `${cashBk.count || 0} عملية كاش | إجمالي: ${formatEgp(cashBk.collected)}`;
        }
        if (instapayEl) instapayEl.textContent = formatEgp(s.instapayRevenue);
        if (instapaySubEl) {
          const ipBk = s.paymentBreakdown?.instapay || {};
          instapaySubEl.textContent = `${ipBk.count || 0} تحويل إنستا باي`;
        }
        if (otherEl) otherEl.textContent = formatEgp(s.otherPaymentMethodsRevenue);
        if (otherSubEl) {
          const unclass = s.paymentBreakdown?.unclassified?.net || 0;
          otherSubEl.textContent = unclass > 0 ? `شامل ${formatEgp(unclass)} غير مصنف تاريخياً` : 'محافظ إلكترونية / بطاقات / رصيد';
        }
        if (outEl) outEl.textContent = formatEgp(s.outstandingInvoices ?? s.totalOutstanding);
        if (outSubEl) {
          outSubEl.textContent = `${(s.unpaidCount || 0) + (s.partialCount || 0)} فاتورة مستحقة أو جزئية`;
        }
        if (voidEl) voidEl.textContent = formatEgp(s.cancelledVoidedInvoices ?? s.totalVoided);
        if (voidSubEl) {
          voidSubEl.textContent = `${s.voidedInvoicesCount || 0} ملغاة | مرتجعات: ${formatEgp(s.totalRefunded)}`;
        }
        if (expEl) expEl.textContent = formatEgp(s.totalExpenses);
        if (expSubEl) {
          expSubEl.textContent = `نقدي: ${formatEgp(s.cashExpenses)} | غير نقدي: ${formatEgp(s.nonCashExpenses)}`;
        }
        if (netEl) netEl.textContent = formatEgp(s.netRevenue);
        if (netSubEl) {
          netSubEl.textContent = `صافي المفوتر بعد المصروفات: ${formatEgp(s.netBilledAfterExpenses)}`;
        }
        if (countEl) countEl.textContent = s.invoicesCount || 0;
        if (avgEl) avgEl.textContent = `متوسط الفاتورة: ${formatEgp(s.averageInvoiceValue)}`;

        // Update Financial Transparency Banner
        const transGrossEl = document.getElementById('transparencyGrossVal');
        const transRefundsEl = document.getElementById('transparencyRefundsVal');
        const transNetEl = document.getElementById('transparencyNetVal');
        const transBilledEl = document.getElementById('transparencyBilledVal');
        const transTreasuryEl = document.getElementById('transparencyTreasuryVal');

        const grossColl = Number(s.totalCollected ?? s.grossCollected ?? 0);
        const refTot = Number(s.totalRefunds ?? s.totalRefunded ?? 0);
        const netColl = Number(s.netCollected ?? (grossColl - refTot));
        const billedTot = Number(s.totalRevenue ?? s.totalBilled ?? 0);
        const treasuryTot = Number(d.cashDrawer?.totalTreasuryFunds ?? 0);

        if (transGrossEl) transGrossEl.textContent = formatEgp(grossColl);
        if (transRefundsEl) transRefundsEl.textContent = formatEgp(refTot);
        if (transNetEl) transNetEl.textContent = formatEgp(netColl);
        if (transBilledEl) transBilledEl.textContent = formatEgp(billedTot);
        if (transTreasuryEl) transTreasuryEl.textContent = formatEgp(treasuryTot);

        // 2. Render Payment Methods Breakdown
        renderPaymentMethodsTable(d.paymentMethods);

        // 3. Render Separate Revenue Categories
        renderRevenueCategories(d.categories);

        // 4. Render Cash Drawer State
        renderCashDrawerState(d.cashDrawer);

        // 5. Render Drinks & Food Analytics
        renderDrinksFoodAnalytics(d.drinksAndFood);

        // 6. Render Operational Expenses
        renderFinExpensesTable(d.expenses || []);

        // 7. Render Daily Closing Preview & History
        renderDailyClosingState(d.dailyClosing, d.closingsHistory || []);

        // 8. Render Charts
        renderFinancialCharts(d.charts);

        // 9. Render Invoices, Payments & General Ledger Tables
        renderCurrentFinTables();
      }

      if (!isSwitching && currentScrollY > 0) {
        window.scrollTo({ top: currentScrollY, behavior: 'instant' });
        requestAnimationFrame(() => window.scrollTo({ top: currentScrollY, behavior: 'instant' }));
      }
    } catch (err) {
      console.error('Failed to load financial dashboard:', err);
    }
  };

  function renderPaymentMethodsTable(pmData) {
    const tbody = document.getElementById('finPaymentMethodsTableBody');
    const totalBadge = document.getElementById('finPmTotalBadge');
    if (!tbody || !pmData) return;

    const totals = pmData.totals || {};
    const netTotal = Number(totals.netCollected ?? pmData.totalNetCollected ?? 0);
    const grossTotal = Number(totals.grossCollected ?? pmData.totalGrossCollected ?? 0);
    const refundsTotal = Number(totals.totalRefunds ?? pmData.totalRefunded ?? 0);
    if (totalBadge) totalBadge.textContent = `صافي المحصل: ${formatEgp(netTotal)}`;

    const rows = pmData.table || [];

    tbody.innerHTML = rows.map(r => {
      const gross = Number(r.grossCollected ?? r.totalCollected ?? 0);
      const ref = Number(r.refunds ?? r.totalRefunded ?? 0);
      const net = Number(r.netCollected ?? 0);
      const lbl = r.label || r.labelAr || r.method;
      const pct = netTotal > 0 ? Math.max(0, Math.round((net / netTotal) * 1000) / 10) : 0;
      return `
        <tr>
          <td>${formatPaymentMethodBadge(r.method)} <strong style="margin-right:4px;">${lbl}</strong></td>
          <td>${r.count || 0}</td>
          <td><strong>${formatEgp(gross)}</strong></td>
          <td style="color:${ref > 0 ? '#ef4444' : 'var(--text-muted)'};">${formatEgp(ref)}</td>
          <td><strong style="color:var(--accent-emerald);">${formatEgp(net)}</strong></td>
          <td><span class="badge">${pct}%</span></td>
        </tr>
      `;
    }).join('') + `
      <tr style="background:rgba(16,185,129,0.08); font-weight:800;">
        <td>📊 الإجمالي الكلي (Total Valid Payments)</td>
        <td>${totals.paymentsCount ?? rows.reduce((s, r) => s + (r.count || 0), 0)}</td>
        <td>${formatEgp(grossTotal)}</td>
        <td style="color:#ef4444;">${formatEgp(refundsTotal)}</td>
        <td style="color:#10b981;">${formatEgp(netTotal)}</td>
        <td>100%</td>
      </tr>
    `;
  }

  function renderRevenueCategories(catData) {
    if (!catData) return;
    const sess = catData.sessionRevenue || {};
    const df = catData.drinksAndFood || catData.drinksAndFoodRevenue || {};
    const srv = catData.additionalServices || catData.additionalServicesRevenue || {};
    const exp = catData.expenses || catData.expensesSection || {};

    const totalNetBilled = (Number(sess.netSessionBilled) || 0) + (Number(df.totalOrdersRevenue ?? df.totalDrinksAndFoodBilled) || 0) + (Number(srv.totalServicesBilled ?? srv.totalAdditionalBilled) || 0);
    const badge = document.getElementById('finCatBilledBadge');
    if (badge) badge.textContent = `صافي المفوتر: ${formatEgp(totalNetBilled)}`;

    const sessRevEl = document.getElementById('finCatSessionRevenue');
    const sessMetaEl = document.getElementById('finCatSessionMeta');
    if (sessRevEl) sessRevEl.textContent = formatEgp(sess.netSessionBilled);
    if (sessMetaEl) {
      sessMetaEl.textContent = `محصل فعلي: ${formatEgp(sess.collectedSessionRevenue)} | ${sess.sessionsCount || 0} جلسة | خصومات: ${formatEgp(sess.discountsAndAdjustments ?? sess.totalDiscountsAndAdjustments)}`;
    }

    const dfRevEl = document.getElementById('finCatDrinksFoodRevenue');
    const dfMetaEl = document.getElementById('finCatDrinksFoodMeta');
    if (dfRevEl) dfRevEl.textContent = formatEgp(df.totalOrdersRevenue ?? df.totalDrinksAndFoodBilled);
    if (dfMetaEl) {
      dfMetaEl.textContent = `مشروبات: ${formatEgp(df.totalDrinksRevenue)} | أطعمة: ${formatEgp(df.totalFoodRevenue)} | محصل: ${formatEgp(df.netCollectedOrdersRevenue ?? df.netCollectedAmount)}`;
    }

    const srvRevEl = document.getElementById('finCatServicesRevenue');
    const srvMetaEl = document.getElementById('finCatServicesMeta');
    if (srvRevEl) srvRevEl.textContent = formatEgp(srv.totalServicesBilled ?? srv.totalAdditionalBilled);
    if (srvMetaEl) {
      srvMetaEl.textContent = `واي فاي إضافي: ${formatEgp(srv.wifiVouchersRevenue)} | محصل: ${formatEgp(srv.collectedServicesRevenue ?? srv.collectedAdditionalRevenue)}`;
    }

    const expTotalEl = document.getElementById('finCatExpensesTotal');
    const expMetaEl = document.getElementById('finCatExpensesMeta');
    if (expTotalEl) expTotalEl.textContent = formatEgp(exp.totalExpenses);
    if (expMetaEl) {
      expMetaEl.textContent = `${exp.expensesCount || 0} سند مصروف | نقدي: ${formatEgp(exp.cashExpenses)}`;
    }
  }

  let currentCashDrawerMovements = [];
  let currentTreasuryAccountFilter = 'all';
  let currentTreasuryTypeFilter = 'all';

  // --- Financial Reconciliation Workspace ---
  let currentReconciliationData = null;
  let currentReconExpectedCash = 0;

  window.loadFinancialReconciliationSection = async function () {
    const customDate = document.getElementById('finCustomDateInput')?.value;
    const rangeSelect = document.getElementById('finRangeSelect')?.value;
    let bDate = getLocalTodayDateStr();
    if (rangeSelect === 'customDate' && customDate) {
      bDate = customDate;
    }
    const excludeTest = document.getElementById('finExcludeTest')?.checked ? 1 : 0;
    try {
      const res = await fetch(`/api/financial/reconciliation?businessDate=${encodeURIComponent(bDate)}&excludeTest=${excludeTest}`);
      const json = await res.json();
      if (json.success && json.data) {
        currentReconciliationData = json.data;
        renderFinancialReconciliationState(json.data);
      }
    } catch (e) {
      console.error('Failed to load reconciliation section:', e);
    }
  };

  function renderFinancialReconciliationState(recon) {
    if (!recon) return;
    const pc = recon.physicalCash || {};
    currentReconExpectedCash = Number(pc.expectedCashBalance) || 0;

    const setEl = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    setEl('reconActiveDateBadge', recon.businessDate || 'اليوم');
    setEl('reconOpeningVal', formatEgp(pc.openingCashBalance));
    setEl('reconCashSalesVal', formatEgp(pc.cashPaymentsReceived));
    setEl('reconCashInVal', formatEgp(pc.otherCashIn));
    setEl('reconCashRefundsVal', formatEgp(pc.cashRefunds));
    setEl('reconCashOutVal', formatEgp((pc.cashWithdrawals || 0) + (pc.cashExpenses || 0)));
    setEl('reconAdjustmentsVal', formatEgp(pc.cashAdjustmentsTotal));
    setEl('reconExpectedCashVal', formatEgp(pc.expectedCashBalance));

    const countedInput = document.getElementById('reconCountedCashInput');
    if (countedInput && document.activeElement !== countedInput) {
      countedInput.value = pc.actualCountedCash !== null && pc.actualCountedCash !== undefined
        ? Number(pc.actualCountedCash).toFixed(2)
        : Number(pc.expectedCashBalance || 0).toFixed(2);
    }
    if (typeof window.onReconCountedCashChange === 'function') {
      window.onReconCountedCashChange();
    }

    // Digital Reconciliation Table
    const tbody = document.getElementById('reconDigitalTableBody');
    const totalBadge = document.getElementById('reconDigitalTotalBadge');
    const digList = recon.digitalReconciliation || [];
    const digNetTotal = digList.reduce((sum, item) => sum + (Number(item.expected) || 0), 0);
    if (totalBadge) totalBadge.textContent = `إجمالي المتوقع: ${formatEgp(digNetTotal)}`;

    if (tbody) {
      if (digList.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" class="loading-cell">لا توجد قنوات دفع رقمية مسجلة</td></tr>';
      } else {
        tbody.innerHTML = digList.map(item => {
          const rec = Number(item.received) || 0;
          const ref = Number(item.refunded) || 0;
          const exp = Number(item.expected) || 0;
          const conf = Number(item.confirmedAmount !== undefined ? item.confirmedAmount : exp);
          const disc = Math.round((conf - exp) * 100) / 100;
          const isConfirmed = Boolean(item.isManuallyConfirmed);

          let badgeHtml = '';
          if (Math.abs(disc) > 0.009) {
            badgeHtml = '<span class="badge badge-recon-discrepancy">⚠️ يوجد فرق</span>';
          } else if (isConfirmed) {
            badgeHtml = '<span class="badge badge-recon-confirmed">🏛️ مؤكد بنكياً</span>';
          } else if (exp === 0) {
            badgeHtml = '<span class="badge">⚪ رصيد صفر</span>';
          } else {
            badgeHtml = '<span class="badge badge-recon-pending">⏳ بانتظار التأكيد</span>';
          }

          return `
            <tr data-method="${item.method}">
              <td><strong>${item.label || item.method}</strong> <span class="badge" style="margin-right:4px;">${item.count || 0} عملية</span></td>
              <td>${formatEgp(rec)}</td>
              <td style="color:${ref > 0 ? '#ef4444' : 'var(--text-muted)'};">${formatEgp(ref)}</td>
              <td><strong style="color:var(--accent-emerald);">${formatEgp(exp)}</strong></td>
              <td>
                <input type="number" step="any" min="0" class="time-input-field"
                  data-method="${item.method}"
                  data-expected="${exp}"
                  value="${conf.toFixed(2)}"
                  style="max-width:115px; display:inline-block; padding:3px 6px; font-size:0.85rem;"
                  oninput="onReconDigitalConfirmedInput(this)">
              </td>
              <td class="recon-disc-val" style="color:${Math.abs(disc) > 0.009 ? '#ef4444' : '#10b981'}; font-weight:700;">
                ${disc > 0 ? '+' : ''}${formatEgp(disc)}
              </td>
              <td class="recon-status-cell">${badgeHtml}</td>
              <td>
                <button type="button" class="btn btn-sm btn-secondary" style="padding:2px 7px; font-size:0.75rem;" onclick="openDigitalChannelInspector('${item.method}')">🔍 فحص الحركات</button>
              </td>
            </tr>
          `;
        }).join('');
      }
    }
  }

  window.onReconDigitalConfirmedInput = function (input) {
    const row = input.closest('tr');
    if (!row) return;
    const exp = parseFloat(input.dataset.expected) || 0;
    const conf = parseFloat(input.value) || 0;
    const disc = Math.round((conf - exp) * 100) / 100;

    const discCell = row.querySelector('.recon-disc-val');
    const statusCell = row.querySelector('.recon-status-cell');
    if (discCell) {
      discCell.textContent = `${disc > 0 ? '+' : ''}${formatEgp(disc)}`;
      discCell.style.color = Math.abs(disc) > 0.009 ? '#ef4444' : '#10b981';
    }
    if (statusCell) {
      if (Math.abs(disc) > 0.009) {
        statusCell.innerHTML = '<span class="badge badge-recon-discrepancy">⚠️ يوجد فرق</span>';
      } else {
        statusCell.innerHTML = '<span class="badge badge-recon-confirmed">🏛️ مؤكد بنكياً</span>';
      }
    }
  };

  window.onReconCountedCashChange = function () {
    const countedInput = document.getElementById('reconCountedCashInput');
    const varianceDisplay = document.getElementById('reconVarianceDisplay');
    const statusBadge = document.getElementById('reconCashStatusBadge');
    const reasonInput = document.getElementById('reconAdjustmentReasonInput');
    if (!countedInput || !varianceDisplay) return;

    const counted = parseFloat(countedInput.value) || 0;
    const variance = Math.round((counted - currentReconExpectedCash) * 100) / 100;

    varianceDisplay.value = `${variance > 0 ? '+' : ''}${formatEgp(variance)}`;
    if (Math.abs(variance) < 0.009) {
      varianceDisplay.style.color = '#10b981';
      if (statusBadge) { statusBadge.textContent = '✅ الخزنة مطابقة'; statusBadge.className = 'badge badge-emerald'; }
      if (reasonInput) reasonInput.required = false;
    } else if (variance > 0) {
      varianceDisplay.style.color = '#f59e0b';
      if (statusBadge) { statusBadge.textContent = '⚠️ زيادة بالخزنة'; statusBadge.className = 'badge badge-warning'; }
      if (reasonInput) reasonInput.required = true;
    } else {
      varianceDisplay.style.color = '#ef4444';
      if (statusBadge) { statusBadge.textContent = '❌ عجز بالخزنة'; statusBadge.className = 'badge badge-danger'; }
      if (reasonInput) reasonInput.required = true;
    }
  };

  window.calcCashDenominations = function () {
    const v200 = (parseInt(document.getElementById('denom200')?.value) || 0) * 200;
    const v100 = (parseInt(document.getElementById('denom100')?.value) || 0) * 100;
    const v50  = (parseInt(document.getElementById('denom50')?.value) || 0) * 50;
    const v20  = (parseInt(document.getElementById('denom20')?.value) || 0) * 20;
    const v10  = (parseInt(document.getElementById('denom10')?.value) || 0) * 10;
    const v5   = (parseInt(document.getElementById('denom5')?.value) || 0) * 5;
    const vCoins = parseFloat(document.getElementById('denomCoins')?.value) || 0;

    const total = v200 + v100 + v50 + v20 + v10 + v5 + vCoins;
    const totalEl = document.getElementById('denomCalculatedTotal');
    if (totalEl) totalEl.textContent = formatEgp(total);
    return total;
  };

  window.applyDenominationTotal = function () {
    const total = window.calcCashDenominations();
    const countedInput = document.getElementById('reconCountedCashInput');
    if (countedInput) {
      countedInput.value = total.toFixed(2);
      window.onReconCountedCashChange();
    }
  };

  window.resetDenominations = function () {
    ['denom200', 'denom100', 'denom50', 'denom20', 'denom10', 'denom5', 'denomCoins'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    window.calcCashDenominations();
  };

  window.submitReconCashAdjustment = async function (e) {
    if (e) e.preventDefault();
    const countedInput = document.getElementById('reconCountedCashInput');
    const reasonInput = document.getElementById('reconAdjustmentReasonInput');
    const counted = parseFloat(countedInput?.value) || 0;
    const reason = reasonInput?.value?.trim() || '';

    const bDate = currentReconciliationData?.businessDate || getLocalTodayDateStr();
    const variance = Math.round((counted - currentReconExpectedCash) * 100) / 100;
    if (Math.abs(variance) > 0.009 && !reason) {
      alert('⚠️ يرجى إدخال سبب واضح لتفسير العجز أو الزيادة بالخزنة قبل اعتماد التسوية!');
      if (reasonInput) reasonInput.focus();
      return;
    }

    try {
      const res = await fetch('/api/financial/cash-drawer/count-adjust', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessDate: bDate,
          actualCountedCash: counted,
          reason: reason || 'تسوية جرد دورية',
          operator: 'admin'
        })
      });
      const data = await res.json();
      if (data.success) {
        alert('✅ تم توثيق جرد الخزنة وتسوية الرصيد الدفتري بنجاح!');
        if (typeof window.loadFinancialReconciliationSection === 'function') window.loadFinancialReconciliationSection();
        if (typeof window.loadCashDrawerSection === 'function') window.loadCashDrawerSection();
      } else {
        alert('❌ خطأ: ' + (data.message || 'فشلت تسوية الجرد'));
      }
    } catch (err) {
      console.error('Error submitting cash adjustment:', err);
      alert('❌ خطأ في الاتصال بالخادم');
    }
  };

  window.openDigitalChannelInspector = function (methodKey) {
    if (!currentReconciliationData || !currentReconciliationData.digitalTransactions) return;
    const txns = currentReconciliationData.digitalTransactions.filter(t => normalizePaymentMethod(t.paymentMethod) === methodKey);

    const titleEl = document.getElementById('reconInspectModalTitle');
    const subEl = document.getElementById('reconInspectModalSubtitle');
    const tbody = document.getElementById('reconInspectTransactionsTbody');
    const modal = document.getElementById('reconChannelInspectModal');

    const methodLabels = {
      instapay: '⚡ معاملات إنستا باي (InstaPay)',
      bank_transfer: '🏛️ التحويلات البنكية (Bank Transfers)',
      vodafone_cash: '📱 فودافون كاش ومحافظ إلكترونية',
      card: '💳 معاملات البطاقات البنكية (POS / Cards)',
      other: '🌐 معاملات رقمية أخرى'
    };

    if (titleEl) titleEl.textContent = methodLabels[methodKey] || `معاملات: ${methodKey}`;
    if (subEl) subEl.textContent = `تاريخ اليومية: ${currentReconciliationData.businessDate} | إجمالي العمليات: ${txns.length}`;

    if (tbody) {
      if (txns.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="loading-cell">لا توجد عمليات مسجلة لهذه القناة في هذا اليوم</td></tr>';
      } else {
        tbody.innerHTML = txns.map(t => {
          const isRefund = t.transactionType === 'REFUND_ISSUED';
          return `
            <tr>
              <td>${formatUiTime(t.createdAt)}</td>
              <td><strong style="color:#00DBFF;">${t.invoiceNumber || t.invoiceId || t.id}</strong></td>
              <td>${t.customerName || '-'}</td>
              <td>${t.customerPhone || '-'}</td>
              <td><code style="color:#cbd5e1;">${t.referenceNumber || '-'}</code></td>
              <td style="color:${isRefund ? '#ef4444' : 'var(--accent-emerald)'}; font-weight:800;">
                ${isRefund ? '-' : '+'}${formatEgp(t.amount)}
              </td>
              <td><span class="badge ${isRefund ? 'badge-void' : 'badge-paid'}">${isRefund ? 'مرتجع' : 'مقبوض'}</span></td>
            </tr>
          `;
        }).join('');
      }
    }

    if (modal) modal.classList.remove('hidden');
  };

  window.closeReconChannelInspectModal = function () {
    const modal = document.getElementById('reconChannelInspectModal');
    if (modal) modal.classList.add('hidden');
  };

  window.loadCashDrawerSection = async function () {
    const drawerDate = document.getElementById('finDrawerDateInput')?.value || getLocalTodayDateStr();
    const excludeTest = document.getElementById('finExcludeTest')?.checked ? 1 : 0;
    try {
      const res = await fetch(`/api/financial/cash-drawer?businessDate=${encodeURIComponent(drawerDate)}&excludeTest=${excludeTest}`);
      const json = await res.json();
      if (json.success && json.data) {
        renderCashDrawerState(json.data);
      }
    } catch (e) {
      console.error('Failed to load cash drawer section:', e);
    }
  };

  function renderCashDrawerState(drawer) {
    if (!drawer) return;
    currentDrawerExpectedCash = Number(drawer.expectedCashBalance) || 0;

    const setEl = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    const physCash = Number(drawer.physicalCashBalance ?? drawer.expectedCashBalance) || 0;
    const instaBal = Number(drawer.instapayBalance ?? drawer.instapayCollected ?? (drawer.digitalSummary?.instapayCollected)) || 0;
    const bankBal = Number(drawer.bankTransferBalance ?? drawer.bankTransferCollected ?? (drawer.digitalSummary?.bankTransferCollected)) || 0;
    const cardsWalletsBal = Number((drawer.cardBalance || 0) + (drawer.vodafoneCashBalance || 0) + (drawer.otherDigitalBalance || 0)
      || ((drawer.digitalSummary?.cardCollected || 0) + (drawer.digitalSummary?.vodafoneCashCollected || 0) + (drawer.digitalSummary?.otherDigitalCollected || 0))) || 0;
    const totalDig = Number(drawer.totalDigitalFunds ?? drawer.totalNonCashCollected ?? (drawer.digitalSummary?.totalNonCashCollected)) || 0;
    const totalTreasury = Number(drawer.totalTreasuryFunds ?? (physCash + totalDig)) || 0;

    // 1. Top Treasury Overview Banner: High-Level Balances
    setEl('treasuryTotalFundsVal', formatEgp(totalTreasury));
    setEl('treasuryPhysicalCashVal', formatEgp(physCash));
    setEl('treasuryDigitalFundsVal', formatEgp(totalDig));

    // 2. Clickable Treasury Breakdown Equation Strip
    setEl('tbPhysicalCash', formatEgp(physCash));
    setEl('tbInstapay', formatEgp(instaBal));
    setEl('tbBank', formatEgp(bankBal));
    setEl('tbCardsWallets', formatEgp(cardsWalletsBal));
    setEl('tbTotalTreasury', formatEgp(totalTreasury));

    // 3. Physical Cash Drawer Equation Strip
    setEl('drawerOpeningVal', formatEgp(drawer.openingCashBalance));
    setEl('drawerCashSalesVal', formatEgp(drawer.cashPaymentsReceived));
    setEl('drawerCashInVal', formatEgp(drawer.otherCashIn));
    setEl('drawerCashRefundsVal', formatEgp(drawer.cashRefunds));
    setEl('drawerCashOutVal', formatEgp(drawer.cashWithdrawals));
    setEl('drawerCashExpensesVal', formatEgp(drawer.cashExpenses));
    setEl('drawerAdjustmentsVal', formatEgp(drawer.cashAdjustmentsTotal ?? drawer.cashAdjustments));
    setEl('drawerExpectedBalanceVal', formatEgp(drawer.expectedCashBalance));

    // 4. Digital payments summary strip (recorded outside physical cash drawer)
    const dig = drawer.digitalSummary || {};
    setEl('drawerInstapayVal', formatEgp(instaBal));
    setEl('drawerBankTransferVal', formatEgp(bankBal));
    setEl('drawerOtherDigitalVal', formatEgp(cardsWalletsBal));
    setEl('drawerTotalNonCashVal', formatEgp(totalDig));

    // Overview section cards
    setEl('ovwCashDrawerExpected', formatEgp(drawer.expectedCashBalance));
    setEl('ovwInstapayCollected', formatEgp(instaBal));
    setEl('ovwNonCashCollected', formatEgp(totalDig));

    const expectedInput = document.getElementById('countExpectedDisplay');
    if (expectedInput) expectedInput.value = formatEgp(drawer.expectedCashBalance);

    const actualInput = document.getElementById('countActualCashInput');
    if (actualInput && document.activeElement !== actualInput) {
      const latestCounted = drawer.latestCount ? drawer.latestCount.actualCountedCash : drawer.actualCountedCash;
      actualInput.value = (latestCounted !== null && latestCounted !== undefined)
        ? Number(latestCounted).toFixed(2)
        : Number(drawer.expectedCashBalance || 0).toFixed(2);
    }
    updateCashCountVariancePreview();

    currentCashDrawerMovements = drawer.movements || drawer.operations || [];
    renderTreasuryAuditTrailTable();
  }

  window.filterTreasuryAuditTrail = function (accountKey) {
    currentTreasuryAccountFilter = accountKey || 'all';
    const tabMap = {
      all: 'filterBtnAll',
      cash: 'filterBtnCash',
      instapay: 'filterBtnInstapay',
      bank_transfer: 'filterBtnBank',
      cards_wallets: 'filterBtnCards'
    };
    const eqMap = {
      all: 'tbBtnTotal',
      cash: 'tbBtnCash',
      instapay: 'tbBtnInstapay',
      bank_transfer: 'tbBtnBank',
      cards_wallets: 'tbBtnCardsWallets'
    };
    Object.keys(tabMap).forEach(k => {
      document.getElementById(tabMap[k])?.classList.toggle('active', k === currentTreasuryAccountFilter);
      document.getElementById(eqMap[k])?.classList.toggle('active', k === currentTreasuryAccountFilter);
    });
    renderTreasuryAuditTrailTable();
  };

  window.applyTreasuryAuditFilters = function () {
    currentTreasuryTypeFilter = document.getElementById('treasuryMovementTypeFilter')?.value || 'all';
    renderTreasuryAuditTrailTable();
  };

  function renderTreasuryAuditTrailTable() {
    let list = currentCashDrawerMovements || [];
    if (currentTreasuryAccountFilter && currentTreasuryAccountFilter !== 'all') {
      if (currentTreasuryAccountFilter === 'cards_wallets') {
        list = list.filter(m => ['card', 'vodafone_cash', 'balance', 'other', 'unclassified'].includes(m.accountKey || m.paymentMethod));
      } else {
        list = list.filter(m => (m.accountKey || m.paymentMethod) === currentTreasuryAccountFilter);
      }
    }
    if (currentTreasuryTypeFilter && currentTreasuryTypeFilter !== 'all') {
      if (currentTreasuryTypeFilter === 'IN') {
        list = list.filter(m => m.direction === 'IN' || (m.type === 'CASH_ADJUSTMENT' && Number(m.amount) > 0));
      } else if (currentTreasuryTypeFilter === 'OUT') {
        list = list.filter(m => m.direction === 'OUT' || (m.type === 'CASH_ADJUSTMENT' && Number(m.amount) < 0));
      } else if (currentTreasuryTypeFilter === 'ADJUST') {
        list = list.filter(m => m.type === 'CASH_ADJUSTMENT' || m.type === 'CASH_COUNT' || m.type === 'OPENING_BALANCE');
      }
    }

    const opsBadge = document.getElementById('drawerOpsCountBadge');
    if (opsBadge) opsBadge.textContent = `${list.length} حركة`;

    const tbody = document.getElementById('cashDrawerOpsTableBody');
    if (!tbody) return;
    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" class="loading-cell">لا توجد حركات مطابقة للفلتر المحدد</td></tr>';
      return;
    }

    const opLabels = {
      OPENING_BALANCE: '🏦 رصيد افتتاحي',
      CASH_IN: '➕ توريد نقدية',
      CASH_OUT: '➖ سحب نقدية',
      CASH_IN_REVERSAL: '🔄 عكس توريد نقدية',
      CASH_OUT_REVERSAL: '🔄 عكس سحب نقدي',
      CASH_PAYMENT: '💵 تحصيل كاش',
      CASH_REFUND: '↩️ استرداد نقدي',
      CASH_EXPENSE: '💸 مصروف نقدي',
      CASH_COUNT: '🧮 جرد خزنة',
      CASH_ADJUSTMENT: '⚖️ تسوية جرد',
      INSTAPAY_PAYMENT: '⚡ تحصيل إنستا باي',
      BANK_TRANSFER_PAYMENT: '🏛️ تحصيل بنكي',
      CARD_PAYMENT: '💳 تحصيل بطاقة',
      WALLET_PAYMENT: '📱 تحصيل محفظة',
      DIGITAL_PAYMENT: '🌐 تحصيل رقمي',
      DIGITAL_REFUND: '↩️ استرداد إلكتروني',
      DIGITAL_EXPENSE: '💸 مصروف إلكتروني'
    };

    const accBadges = {
      cash: '<span class="badge-account badge-account-cash">💵 كاش الدرج</span>',
      instapay: '<span class="badge-account badge-account-instapay">⚡ إنستا باي</span>',
      bank_transfer: '<span class="badge-account badge-account-bank">🏛️ بنك</span>',
      card: '<span class="badge-account badge-account-card">💳 بطاقة</span>',
      vodafone_cash: '<span class="badge-account badge-account-wallet">📱 محفظة</span>',
      balance: '<span class="badge-account badge-account-wallet">🪙 رصيد</span>',
      other: '<span class="badge-account badge-account-wallet">🌐 حسابات أخرى</span>'
    };

    tbody.innerHTML = list.map(o => {
      const t = o.type || o.opType;
      const isCancelled = Boolean(o.isCancelled || o.status === 'cancelled');
      const isReversal = Boolean(o.isReversal || t === 'CASH_IN_REVERSAL' || t === 'CASH_OUT_REVERSAL');
      const canCancel = Boolean(o.cancellable || (!isCancelled && !isReversal && (t === 'CASH_IN' || t === 'CASH_OUT')));
      const isOut = o.direction === 'OUT' || (t === 'CASH_ADJUSTMENT' && Number(o.amount) < 0) || t === 'CASH_IN_REVERSAL';
      const acc = o.accountKey || (o.paymentMethod === 'cash' ? 'cash' : (o.paymentMethod === 'instapay' ? 'instapay' : 'other'));
      const accBadge = accBadges[acc] || `<span class="badge">${o.accountLabel || acc}</span>`;
      const prevBal = o.accountPreviousBalance ?? o.previousBalance;
      const newBal = o.accountNewBalance ?? o.newBalance;
      const trBal = o.treasuryNewBalance;

      let typeBadge = `<span class="badge">${opLabels[t] || o.category || t}</span>`;
      let amountDisplay = `<strong style="color:${!isOut ? 'var(--accent-emerald)' : '#ef4444'};">${isOut ? '-' : '+'}${formatEgp(Math.abs(o.amount))}</strong>`;
      let reasonDisplay = escapeHtml(o.reason || (o.referenceNumber ? `مرجع: ${o.referenceNumber}` : '--'));
      let rowStyle = '';

      if (isCancelled) {
        rowStyle = 'style="background:rgba(239, 68, 68, 0.05); opacity:0.8;"';
        typeBadge = `<span class="badge" style="background:rgba(239,68,68,0.18); color:#f87171; border:1px solid rgba(239,68,68,0.35);" title="تم الإلغاء بواسطة ${escapeHtml(o.cancelledBy || 'المسؤول')} في ${formatUiDateTime(o.cancelledAt)} - السبب: ${escapeHtml(o.cancelReason || '')}">🚫 ملغاة (${opLabels[t] || o.category || t})</span>`;
        amountDisplay = `<s style="color:#ef4444; font-weight:700;">${isOut ? '-' : '+'}${formatEgp(Math.abs(o.amount))}</s>`;
        reasonDisplay += `<br><small style="color:#f87171; font-size:10px;">⚠️ أُلغيت: ${escapeHtml(o.cancelReason || 'بدون سبب')} (${escapeHtml(o.cancelledBy || 'المسؤول')})</small>`;
      } else if (isReversal) {
        rowStyle = 'style="background:rgba(0, 219, 255, 0.04);"';
        typeBadge = `<span class="badge" style="background:rgba(0, 219, 255, 0.18); color:#00DBFF; border:1px solid rgba(0, 219, 255, 0.35);">🔄 حركة عكسية</span>`;
      }

      let actionCell = '<span style="color:var(--text-muted); font-size:11px;">--</span>';
      if (isCancelled) {
        actionCell = `<span class="badge" style="font-size:10px; color:#f87171; background:rgba(239,68,68,0.15); border:1px solid rgba(239,68,68,0.3); padding:3px 6px; border-radius:4px;" title="تم الإلغاء في ${formatUiDateTime(o.cancelledAt)} بواسطة ${escapeHtml(o.cancelledBy || '')}">ملغاة 🚫</span>`;
      } else if (isReversal) {
        actionCell = `<span class="badge" style="font-size:10px; color:#00DBFF; background:rgba(0,219,255,0.12); border:1px solid rgba(0,219,255,0.25); padding:3px 6px; border-radius:4px;" title="عملية عكسية لتسوية المعاملة #${escapeHtml(o.referenceNumber || o.referenceId || '')}">عكسية 🔄</span>`;
      } else if (canCancel) {
        actionCell = `
          <button type="button" class="btn btn-sm btn-outline-danger btn-cancel-treasury-op"
            style="padding: 3px 8px; font-size: 11px; border-radius: 4px; display: inline-flex; align-items: center; gap: 4px; border: 1px solid rgba(239, 68, 68, 0.45); color: #f87171; background: transparent; cursor: pointer; transition: all 0.2s;"
            onmouseover="this.style.background='rgba(239, 68, 68, 0.15)'"
            onmouseout="this.style.background='transparent'"
            onclick="openCancelTreasuryOpModal('${o.id}', '${t}', ${o.amount}, '${encodeURIComponent(o.reason || '')}', '${o.businessDate || ''}')"
            title="إلغاء المعاملة وتسجيل حركة عكسية">
            <span>↩️</span>
            <span>إلغاء</span>
          </button>
        `;
      }

      return `
        <tr data-op-id="${o.id}" ${rowStyle}>
          <td>${formatUiDateTime(o.timestamp || o.createdAt)}</td>
          <td>${accBadge}</td>
          <td>${typeBadge}</td>
          <td>${amountDisplay}</td>
          <td style="font-size:11px;">${(prevBal !== null && prevBal !== undefined && newBal !== null && newBal !== undefined) ? `${formatEgp(prevBal)} ← <strong>${formatEgp(newBal)}</strong>` : '--'}</td>
          <td style="font-size:11px; font-weight:700; color:#38bdf8;">${trBal !== null && trBal !== undefined ? formatEgp(trBal) : '--'}</td>
          <td>
            <small style="color:#00DBFF; font-size:10px; font-weight:700;">#${escapeHtml(o.id)}</small><br>
            ${reasonDisplay}
          </td>
          <td><code>${escapeHtml(o.operator || 'local-system')}</code></td>
          <td style="text-align:center;">${actionCell}</td>
        </tr>
      `;
    }).join('');
  }

  window.updateCashCountVariancePreview = function () {
    const actualVal = Number(document.getElementById('countActualCashInput')?.value || 0);
    const variance = Math.round((actualVal - currentDrawerExpectedCash) * 100) / 100;
    const varDisplay = document.getElementById('countVarianceDisplay');
    if (varDisplay) {
      if (Math.abs(variance) < 0.009) {
        varDisplay.value = '0.00 EGP (مطابق تماماً ✅)';
        varDisplay.style.color = '#10b981';
      } else if (variance > 0) {
        varDisplay.value = `+${variance.toFixed(2)} EGP (زيادة بالخزنة ⬆️)`;
        varDisplay.style.color = '#38bdf8';
      } else {
        varDisplay.value = `${variance.toFixed(2)} EGP (عجز بالخزنة ⚠️)`;
        varDisplay.style.color = '#ef4444';
      }
    }
  };

  window.submitCashCountAdjustment = async function (event) {
    event.preventDefault();
    const businessDate = document.getElementById('finDrawerDateInput')?.value || getLocalTodayDateStr();
    const actualCountedCash = Number(document.getElementById('countActualCashInput')?.value);
    const reason = document.getElementById('countReasonInput')?.value?.trim() || '';
    const operator = document.getElementById('countOperatorInput')?.value?.trim() || 'admin';
    const recordAdjustment = document.getElementById('countApplyAdjustmentCheck')?.checked || false;

    const variance = Math.round((actualCountedCash - currentDrawerExpectedCash) * 100) / 100;
    if (Math.abs(variance) > 0.009 && !reason) {
      alert('⚠️ يوجد فرق بين الرصيد المتوقع والنقدية المعدودة. يرجى كتابة سبب الفرق قبل حفظ التسوية.');
      return;
    }

    try {
      const res = await fetch('/api/financial/cash-drawer/count-adjust', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessDate, actualCountedCash, reason, operator, recordAdjustment })
      });
      const json = await res.json();
      if (json.success) {
        alert(`✅ ${json.message}`);
        document.getElementById('countReasonInput').value = '';
        await loadFinancialLedger();
      } else {
        alert(`❌ ${json.message || 'تعذر حفظ الجرد'}`);
      }
    } catch (e) {
      alert(`❌ خطأ: ${e.message}`);
    }
  };

  window.openCashDrawerModal = function (mode) {
    const modal = document.getElementById('cashDrawerOpModal');
    const typeInput = document.getElementById('drawerOpTypeInput');
    const titleEl = document.getElementById('drawerOpModalTitle');
    const badgeEl = document.getElementById('drawerOpModalBadge');
    const dateInput = document.getElementById('drawerOpDateInput');
    const amountInput = document.getElementById('drawerOpAmountInput');
    const reasonInput = document.getElementById('drawerOpReasonInput');
    const catInput = document.getElementById('drawerOpCategoryInput');

    if (typeInput) typeInput.value = mode;
    if (dateInput) dateInput.value = document.getElementById('finDrawerDateInput')?.value || getLocalTodayDateStr();
    if (amountInput) amountInput.value = '';
    if (reasonInput) reasonInput.value = mode === 'OPENING' ? 'تعيين الرصيد الافتتاحي لدرج النقدية' : '';

    if (mode === 'OPENING') {
      if (titleEl) titleEl.textContent = '🏦 تعيين الرصيد الافتتاحي للخزنة';
      if (badgeEl) badgeEl.textContent = 'الرصيد الافتتاحي (Opening Balance)';
      if (catInput) catInput.value = 'رصيد افتتاحي';
    } else if (mode === 'CASH_IN') {
      if (titleEl) titleEl.textContent = '➕ توريد نقدية إضافية للخزنة (Cash In)';
      if (badgeEl) badgeEl.textContent = 'توريد نقدية (Cash In)';
      if (catInput) catInput.value = 'تغذية خزنة / فكة';
    } else {
      if (titleEl) titleEl.textContent = '➖ سحب نقدية من الخزنة (Cash Out)';
      if (badgeEl) badgeEl.textContent = 'سحب نقدية (Cash Out)';
      if (catInput) catInput.value = 'سحب إداري / توريد للبنك';
    }

    if (modal) modal.classList.remove('hidden');
    syncBodyModalLock();
  };

  window.closeCashDrawerModal = function () {
    const modal = document.getElementById('cashDrawerOpModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
  };

  window.submitCashDrawerModalForm = async function (event) {
    event.preventDefault();
    const mode = document.getElementById('drawerOpTypeInput')?.value || 'OPENING';
    const businessDate = document.getElementById('drawerOpDateInput')?.value || getLocalTodayDateStr();
    const amount = Number(document.getElementById('drawerOpAmountInput')?.value);
    const category = document.getElementById('drawerOpCategoryInput')?.value || 'عام';
    const operator = document.getElementById('drawerOpOperatorInput')?.value || 'admin';
    const reason = document.getElementById('drawerOpReasonInput')?.value?.trim() || '';

    try {
      const endpoint = mode === 'OPENING' ? '/api/financial/cash-drawer/opening' : '/api/financial/cash-drawer/movement';
      const payload = mode === 'OPENING'
        ? { businessDate, amount, reason, operator }
        : { businessDate, opType: mode, amount, category, reason, operator };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json();
      if (json.success) {
        alert(`✅ ${json.message}`);
        closeCashDrawerModal();
        const drawerDateEl = document.getElementById('finDrawerDateInput');
        if (drawerDateEl) drawerDateEl.value = businessDate;
        await loadFinancialLedger();
      } else {
        alert(`❌ ${json.message || 'تعذر حفظ حركة الخزنة'}`);
      }
    } catch (e) {
      alert(`❌ خطأ: ${e.message}`);
    }
  };

  window.openCancelTreasuryOpModal = function (opId, opType, amount, encodedReason, businessDate) {
    const modal = document.getElementById('cancelTreasuryOpModal');
    if (!modal) return;

    const decodedReason = encodedReason ? decodeURIComponent(encodedReason) : '';
    const typeLabel = opType === 'CASH_IN' ? 'توريد نقدية (Cash In)' : (opType === 'CASH_OUT' ? 'سحب نقدية (Cash Out)' : opType);

    const idInput = document.getElementById('cancelOpIdInput');
    if (idInput) idInput.value = opId;

    const idDisplay = document.getElementById('cancelOpIdDisplay');
    if (idDisplay) idDisplay.textContent = opId;

    const typeDisplay = document.getElementById('cancelOpTypeDisplay');
    if (typeDisplay) {
      typeDisplay.textContent = typeLabel;
      typeDisplay.className = opType === 'CASH_IN' ? 'badge badge-success' : 'badge badge-danger';
    }

    const amtDisplay = document.getElementById('cancelOpAmountDisplay');
    if (amtDisplay) amtDisplay.textContent = formatEgp(amount);

    const reasonDisplay = document.getElementById('cancelOpReasonDisplay');
    if (reasonDisplay) reasonDisplay.textContent = decodedReason || '--';

    const dateDisplay = document.getElementById('cancelOpDateDisplay');
    if (dateDisplay) dateDisplay.textContent = businessDate || '--';

    const reasonInput = document.getElementById('cancelOpReasonInput');
    if (reasonInput) reasonInput.value = '';

    const pinInput = document.getElementById('cancelOpPinInput');
    if (pinInput) pinInput.value = '';

    const alertEl = document.getElementById('cancelOpModalAlert');
    if (alertEl) {
      alertEl.classList.add('hidden');
      alertEl.textContent = '';
    }

    modal.classList.remove('hidden');
    syncBodyModalLock();
    setTimeout(() => { if (reasonInput) reasonInput.focus(); }, 100);
  };

  window.closeCancelTreasuryOpModal = function () {
    const modal = document.getElementById('cancelTreasuryOpModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
  };

  window.submitCancelTreasuryOp = async function (event) {
    event.preventDefault();
    const opId = document.getElementById('cancelOpIdInput')?.value;
    const reason = document.getElementById('cancelOpReasonInput')?.value?.trim();
    const operator = document.getElementById('cancelOpOperatorInput')?.value?.trim() || 'admin';
    const pin = document.getElementById('cancelOpPinInput')?.value?.trim() || '';

    const alertEl = document.getElementById('cancelOpModalAlert');
    const submitBtn = document.getElementById('btnConfirmCancelOp');

    if (!reason || reason.length < 3) {
      if (alertEl) {
        alertEl.textContent = 'يرجى كتابة سبب مفصل لإلغاء المعاملة (3 أحرف على الأقل)';
        alertEl.classList.remove('hidden');
      }
      return;
    }

    try {
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span>⏳ جاري الإلغاء والعكس...</span>';
      }

      const res = await fetch(`/api/financial/cash-drawer/movement/${encodeURIComponent(opId)}/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'cancel_' + opId + '_' + Date.now()
        },
        body: JSON.stringify({ reason, operator, pin })
      });

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.message || 'فشل إلغاء المعاملة');
      }

      closeCancelTreasuryOpModal();

      if (typeof showToast === 'function') {
        showToast(json.message || 'تم إلغاء المعاملة وتسجيل حركة عكسية بنجاح', 'success');
      } else if (typeof setBannerState === 'function') {
        setBannerState('success', 'إلغاء المعاملة وتسجيل حركة عكسية', json.message || 'تمت العملية بنجاح');
      }

      // Reload cash drawer and treasury data
      if (typeof loadCashDrawerSection === 'function') {
        await loadCashDrawerSection();
      }
      if (typeof loadFinancialOverview === 'function') {
        loadFinancialOverview();
      }
    } catch (err) {
      if (alertEl) {
        alertEl.textContent = err.message || 'حدث خطأ أثناء إلغاء المعاملة';
        alertEl.classList.remove('hidden');
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>↩️ تأكيد الإلغاء والعكس المالي</span>';
      }
    }
  };

  // Drinks & Food Revenue Section
  window.loadDrinksFoodAnalyticsSection = async function () {
    const q = getActiveFinQueryParams();
    const category = document.getElementById('dfCategoryFilter')?.value || 'all';
    const product = document.getElementById('dfProductSearch')?.value?.trim() || '';
    q.params.set('category', category);
    if (product) q.params.set('product', product);

    try {
      const res = await fetch(`/api/financial/drinks-food?${q.params.toString()}`);
      const json = await res.json();
      if (json.success && json.data) {
        renderDrinksFoodAnalytics(json.data);
      }
    } catch (e) {
      console.error('Error loading drinks & food analytics:', e);
    }
  };

  function renderDrinksFoodAnalytics(df) {
    if (!df) return;
    const setEl = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    const prods = df.productSales || df.productsBreakdown || [];
    const cats = df.categorySales || df.categoriesBreakdown || [];
    const drinksUnits = prods.filter(p => p.type !== 'food').reduce((s, p) => s + (p.quantitySold || 0), 0);
    const foodUnits = prods.filter(p => p.type === 'food').reduce((s, p) => s + (p.quantitySold || 0), 0);

    setEl('dfKpiDrinksRev', formatEgp(df.totalDrinksRevenue));
    setEl('dfKpiDrinksQty', `${df.drinksQuantitySold ?? drinksUnits} وحدة مشروبات مباعة`);
    setEl('dfKpiFoodRev', formatEgp(df.totalFoodRevenue));
    setEl('dfKpiFoodQty', `${df.foodQuantitySold ?? foodUnits} وحدة أطعمة وسناكس`);
    setEl('dfKpiTotalOrders', `${df.ordersCount ?? df.numberOfOrders ?? 0} طلب`);
    setEl('dfKpiTotalUnits', `إجمالي الوحدات المباعة: ${df.totalItemsSold ?? df.totalQuantitySold ?? 0}`);
    setEl('dfKpiNetCollected', formatEgp(df.netCollectedOrdersRevenue ?? df.netCollectedAmount));
    setEl('dfKpiTotalBilled', `إجمالي المفوتر: ${formatEgp(df.totalOrdersRevenue ?? df.totalDrinksAndFoodRevenue)}`);
    setEl('dfKpiCancelledCount', `${df.cancelledOrdersCount || 0} طلب ملغي`);
    setEl('dfKpiCancelledAmount', `بقيمة: ${formatEgp(df.cancelledOrdersAmount)}`);

    const prodTbody = document.getElementById('dfProductsTableBody');
    if (prodTbody) {
      if (prods.length === 0) {
        prodTbody.innerHTML = '<tr><td colspan="6" class="loading-cell">لا توجد مبيعات مشروبات أو أطعمة مطابقة في هذه الفترة</td></tr>';
      } else {
        prodTbody.innerHTML = prods.map(p => `
          <tr>
            <td><strong>${p.name || p.productName}</strong></td>
            <td><span class="badge">${p.category}</span></td>
            <td>${p.ordersCount || 0}</td>
            <td><strong>${p.quantitySold || 0}</strong></td>
            <td><strong>${formatEgp(p.revenue ?? p.totalRevenue)}</strong></td>
            <td style="color:var(--accent-emerald); font-weight:700;">${formatEgp(p.collectedRevenue)}</td>
          </tr>
        `).join('');
      }
    }

    const catTbody = document.getElementById('dfCategoriesTableBody');
    if (catTbody) {
      if (cats.length === 0) {
        catTbody.innerHTML = '<tr><td colspan="4" class="loading-cell">لا توجد بيانات تصنيفات</td></tr>';
      } else {
        catTbody.innerHTML = cats.map(c => `
          <tr>
            <td><strong>${c.category}</strong></td>
            <td>${c.productsCount ?? c.ordersCount ?? 0}</td>
            <td>${c.quantitySold || 0}</td>
            <td><strong style="color:var(--accent-cyan);">${formatEgp(c.revenue ?? c.totalRevenue)}</strong></td>
          </tr>
        `).join('');
      }
    }

    const cancelTbody = document.getElementById('dfCancelledOrdersTableBody');
    if (cancelTbody) {
      const cancelled = df.cancelledOrders || [];
      if (cancelled.length === 0) {
        cancelTbody.innerHTML = '<tr><td colspan="6" class="loading-cell">لا توجد طلبات ملغاة في هذه الفترة</td></tr>';
      } else {
        cancelTbody.innerHTML = cancelled.map(c => `
          <tr>
            <td style="font-size:11px;">${formatUiDateTime(c.timestamp || c.cancelledAt)}</td>
            <td><strong>${c.itemName || c.productName}</strong></td>
            <td>${c.customerName || c.customerId || '--'}</td>
            <td>${c.quantity || 1}</td>
            <td style="color:#ef4444; font-weight:700;">${formatEgp(c.amount ?? c.totalAmount)}</td>
            <td style="font-size:11px;">${c.reason || '--'}</td>
          </tr>
        `).join('');
      }
    }
  }

  // Operational Expenses Section
  function renderFinExpensesTable(expenses) {
    const tbody = document.getElementById('finExpensesTableBody');
    if (!tbody) return;
    if (!expenses || expenses.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" class="loading-cell">لا توجد مصروفات تشغيلية مسجلة في هذه الفترة</td></tr>';
      return;
    }
    tbody.innerHTML = expenses.map(e => {
      const isCancelled = e.status === 'cancelled';
      return `
        <tr class="${isCancelled ? 'row-voided' : ''}">
          <td><code>${e.expenseNumber || e.id}</code></td>
          <td style="font-size:12px;">${formatUiDateTime(e.expenseDate || e.createdAt)}</td>
          <td><span class="badge">${e.category}</span></td>
          <td><strong>${e.title || e.reason}</strong>${e.notes ? `<div style="font-size:11px;color:var(--text-muted);">${e.notes}</div>` : ''}</td>
          <td>${formatPaymentMethodBadge(e.paymentMethod)}</td>
          <td><strong style="color:#f97316;">${formatEgp(e.amount)}</strong></td>
          <td><code>${e.operator || 'admin'}</code></td>
          <td>
            <span class="badge ${isCancelled ? 'badge-void' : 'badge-paid'}">
              ${isCancelled ? 'ملغي' : 'معتمد'}
            </span>
          </td>
          <td>
            ${!isCancelled ? `<button type="button" class="btn-sm btn-danger" onclick="cancelExpenseItem('${e.id}')">🚫 إلغاء</button>` : '--'}
          </td>
        </tr>
      `;
    }).join('');
  }

  window.openAddExpenseModal = function () {
    const modal = document.getElementById('addExpenseModal');
    const dateInput = document.getElementById('expDateInput');
    if (dateInput) dateInput.value = getLocalTodayDateStr();
    const amountInput = document.getElementById('expAmountInput');
    if (amountInput) amountInput.value = '';
    const reasonInput = document.getElementById('expReasonInput');
    if (reasonInput) reasonInput.value = '';
    if (modal) modal.classList.remove('hidden');
    syncBodyModalLock();
  };

  window.closeAddExpenseModal = function () {
    const modal = document.getElementById('addExpenseModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
  };

  window.submitAddExpenseForm = async function (event) {
    event.preventDefault();
    const category = document.getElementById('expCategoryInput')?.value || 'مصروفات عامة';
    const amount = Number(document.getElementById('expAmountInput')?.value);
    const paymentMethod = document.getElementById('expMethodInput')?.value || 'cash';
    const businessDate = document.getElementById('expDateInput')?.value || getLocalTodayDateStr();
    const reason = document.getElementById('expReasonInput')?.value?.trim() || '';
    const referenceNumber = document.getElementById('expRefInput')?.value?.trim() || '';
    const operator = document.getElementById('expOperatorInput')?.value?.trim() || 'admin';

    try {
      const res = await fetch('/api/financial/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category, amount, paymentMethod, businessDate, reason, referenceNumber, operator })
      });
      const json = await res.json();
      if (json.success) {
        alert(`✅ ${json.message}`);
        closeAddExpenseModal();
        await loadFinancialLedger();
      } else {
        alert(`❌ ${json.message || 'تعذر تسجيل المصروف'}`);
      }
    } catch (e) {
      alert(`❌ خطأ: ${e.message}`);
    }
  };

  window.cancelExpenseItem = async function (expenseId) {
    const reason = prompt('يرجى إدخال سبب إلغاء سند المصروف:', 'خطأ في الإدخال');
    if (!reason) return;
    try {
      const res = await fetch(`/api/financial/expenses/${encodeURIComponent(expenseId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason, operator: 'admin' })
      });
      const json = await res.json();
      if (json.success) {
        alert(`✅ ${json.message}`);
        await loadFinancialLedger();
      } else {
        alert(`❌ ${json.message || 'تعذر إلغاء المصروف'}`);
      }
    } catch (e) {
      alert(`❌ خطأ: ${e.message}`);
    }
  };

  // Daily Financial Closing Workflow
  window.loadDailyClosingPreview = async function () {
    const businessDate = document.getElementById('closingBusinessDateInput')?.value || getLocalTodayDateStr();
    const excludeTest = document.getElementById('finExcludeTest')?.checked ? 1 : 0;
    try {
      const res = await fetch(`/api/financial/daily-closing?businessDate=${encodeURIComponent(businessDate)}&excludeTest=${excludeTest}`);
      const json = await res.json();
      if (json.success) {
        const preview = json.data?.preview || json.data;
        const history = json.history || json.data?.history || [];
        renderDailyClosingState(preview, history);
      }
    } catch (e) {
      console.error('Error loading daily closing preview:', e);
    }
  };

  function renderDailyClosingState(preview, history) {
    if (!preview) return;
    const s = preview.summary || {};
    const dr = preview.cashDrawer || {};
    const cat = preview.categories || {};
    currentClosingExpectedCash = Number(dr.expectedCashBalance) || 0;

    const setEl = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    setEl('clsReviewBilled', formatEgp(s.totalRevenue ?? s.totalBilled));
    setEl('clsReviewCollected', formatEgp(s.netCollected ?? s.totalCollected));
    setEl('clsReviewCash', formatEgp(s.cashRevenue));
    setEl('clsReviewInstapay', formatEgp(s.instapayRevenue));
    setEl('clsReviewBankTransfer', formatEgp(s.bankTransferRevenue ?? s.paymentMethods?.bank_transfer?.net ?? 0));
    setEl('clsReviewCard', formatEgp(s.cardRevenue ?? s.paymentMethods?.card?.net ?? 0));
    setEl('clsReviewWallets', formatEgp(s.vodafoneCashRevenue ?? s.paymentMethods?.vodafone_cash?.net ?? 0));
    setEl('clsReviewOther', formatEgp(s.otherPaymentMethodsRevenue));
    setEl('clsReviewUnclassified', formatEgp(s.unclassifiedRevenue ?? s.paymentMethods?.unclassified?.net ?? 0));
    setEl('clsReviewRefunds', formatEgp(s.totalRefunds));
    setEl('clsReviewOutstanding', formatEgp(s.totalOutstanding));
    setEl('clsReviewSessions', formatEgp(cat.sessionRevenue?.netSessionBilled));
    setEl('clsReviewDrinksFood', formatEgp(cat.drinksAndFood?.totalOrdersRevenue ?? cat.drinksAndFoodRevenue?.totalDrinksAndFoodBilled));
    setEl('clsReviewExpenses', formatEgp((s.totalExpenses || 0) + (dr.cashWithdrawals || 0)));
    setEl('clsReviewNet', formatEgp(s.netRevenue));

    // Step 2 Physical Cash Drawer & Treasury items:
    const physCash = Number(dr.physicalCashBalance ?? dr.expectedCashBalance) || 0;
    const instaBal = Number(preview.instapayBalance ?? dr.instapayBalance ?? s.instapayRevenue ?? 0);
    const totalDig = Number(preview.totalDigitalFunds ?? dr.totalDigitalFunds ?? 0);
    const otherDigBal = Math.max(0, Math.round((totalDig - instaBal) * 100) / 100);
    const totalTreasury = Number(preview.totalTreasuryFunds ?? dr.totalTreasuryFunds ?? (physCash + totalDig));

    setEl('clsExpectedOpening', formatEgp(dr.openingCashBalance));
    setEl('clsCashSales', formatEgp(dr.cashPaymentsReceived));
    setEl('clsCashIn', formatEgp(dr.otherCashIn));
    setEl('clsCashOut', formatEgp((dr.cashWithdrawals || 0) + (dr.cashExpenses || 0) + (dr.cashRefunds || 0)));
    setEl('clsExpectedCash', formatEgp(physCash));
    setEl('clsClosingInstapay', formatEgp(instaBal));
    setEl('clsClosingOtherDigital', formatEgp(otherDigBal));
    setEl('clsTotalTreasuryFunds', formatEgp(totalTreasury));

    // Digital Payment Reconciliation Table
    const digTbody = document.getElementById('clsDigitalReconciliationTbody');
    const digTotalBadge = document.getElementById('clsDigitalTotalBadge');
    const digList = preview.digitalReconciliation || [];
    const digNetTotal = digList.reduce((sum, item) => sum + (Number(item.expected) || 0), 0);
    if (digTotalBadge) digTotalBadge.textContent = `إجمالي الرقمي الصافي: ${formatEgp(digNetTotal)}`;

    if (digTbody) {
      if (digList.length === 0) {
        digTbody.innerHTML = '<tr><td colspan="7" class="loading-cell">لا توجد حركات إلكترونية مسجلة لهذا اليوم</td></tr>';
      } else {
        const isClosed = Boolean(preview.isClosed);
        digTbody.innerHTML = digList.map((item) => {
          const rec = Number(item.received) || 0;
          const ref = Number(item.refunded) || 0;
          const exp = Number(item.expected) || 0;
          const conf = Number(item.confirmedAmount !== undefined ? item.confirmedAmount : exp);
          const disc = Math.round((conf - exp) * 100) / 100;
          let statusBadge = '<span class="badge badge-paid">✅ مطابق</span>';
          if (Math.abs(disc) > 0.009) {
            statusBadge = '<span class="badge badge-void">⚠️ فرق مطابقة</span>';
          } else if (item.status === 'confirmed' || item.status === 'bank_confirmed') {
            statusBadge = '<span class="badge badge-cyan">🏛️ تأكيد بنكي</span>';
          } else if (exp > 0) {
            statusBadge = '<span class="badge badge-paid">✅ مسجل ومطابق</span>';
          } else {
            statusBadge = '<span class="badge">📝 مسجل بالبوز</span>';
          }

          return `
            <tr data-method="${item.method}">
              <td><strong>${item.label || item.method}</strong> (${item.count || 0} عملية)</td>
              <td>${formatEgp(rec)}</td>
              <td style="color:${ref > 0 ? '#ef4444' : 'var(--text-muted)'};">${formatEgp(ref)}</td>
              <td><strong style="color:var(--accent-emerald);">${formatEgp(exp)}</strong></td>
              <td>
                <input type="number" step="any" min="0" class="time-input-field cls-dig-conf-input"
                  data-method="${item.method}"
                  data-expected="${exp}"
                  value="${conf.toFixed(2)}"
                  style="max-width:130px; display:inline-block; padding:4px 8px; font-size:0.85rem;"
                  ${isClosed ? 'readonly' : ''}
                  oninput="onDigitalConfirmedChange(this)">
              </td>
              <td class="cls-dig-disc-cell" style="color:${Math.abs(disc) > 0.009 ? '#ef4444' : '#10b981'}; font-weight:700;">
                ${disc > 0 ? '+' : ''}${formatEgp(disc)}
              </td>
              <td class="cls-dig-status-cell">${statusBadge}</td>
            </tr>
          `;
        }).join('');
      }
    }

    const actualInput = document.getElementById('clsActualCountedCashInput');
    if (actualInput && document.activeElement !== actualInput) {
      actualInput.value = preview.existingClosing
        ? Number(preview.existingClosing.actualCountedCash || 0).toFixed(2)
        : Number(dr.expectedCashBalance || 0).toFixed(2);
    }
    updateClosingVariancePreview();

    const statusBadge = document.getElementById('closingStatusBadge');
    const closedBanner = document.getElementById('closingAlreadyClosedBanner');
    const closedDetails = document.getElementById('closingClosedDetailsText');
    const confirmBtn = document.getElementById('btnConfirmDailyClosing');

    if (preview.isClosed && preview.existingClosing) {
      const cNum = preview.existingClosing.closingNumber || preview.existingClosing.id;
      if (statusBadge) {
        statusBadge.textContent = `🔒 مغلقة (${cNum})`;
        statusBadge.className = 'badge badge-void';
      }
      if (closedBanner) closedBanner.classList.remove('hidden');
      if (closedDetails) {
        closedDetails.textContent = `رقم التقرير: ${cNum} | بواسطة: ${preview.existingClosing.closedBy} | وقت الإغلاق: ${formatUiDateTime(preview.existingClosing.closedAt)}`;
      }
      if (confirmBtn) confirmBtn.disabled = true;
    } else {
      const isReopened = preview.existingClosing && preview.existingClosing.status === 'reopened';
      if (statusBadge) {
        statusBadge.textContent = isReopened ? '🔓 معاد فتحها للتصحيح (Reopened)' : '🟢 مفتوحة (Open)';
        statusBadge.className = isReopened ? 'badge badge-partial' : 'badge badge-paid';
      }
      if (closedBanner) closedBanner.classList.add('hidden');
      if (confirmBtn) confirmBtn.disabled = false;
    }

    const histTbody = document.getElementById('finClosingsHistoryTableBody');
    if (histTbody) {
      if (!history || history.length === 0) {
        histTbody.innerHTML = '<tr><td colspan="10" class="loading-cell">لا توجد تقارير إغلاق يومي سابقة</td></tr>';
      } else {
        histTbody.innerHTML = history.map(c => `
          <tr>
            <td><code>${c.closingNumber || c.id}</code></td>
            <td><strong>${c.businessDate}</strong></td>
            <td>${formatEgp(c.totalBilled)}</td>
            <td style="color:var(--accent-emerald);font-weight:700;">${formatEgp(c.totalCollected)}</td>
            <td>${formatEgp(c.expectedCashBalance)}</td>
            <td><strong>${formatEgp(c.actualCountedCash)}</strong></td>
            <td style="color:${Math.abs(c.cashVariance) > 0.009 ? '#ef4444' : '#10b981'};">${formatEgp(c.cashVariance)}</td>
            <td><span class="badge ${c.status === 'closed' ? 'badge-paid' : 'badge-partial'}">${c.status === 'closed' ? '🔒 مغلقة' : '🔓 معاد فتحها'}</span></td>
            <td><code>${c.closedBy}</code></td>
            <td>
              <button type="button" class="btn-sm btn-secondary" onclick="selectClosingDateFromHistory('${c.businessDate}')">📂 عرض</button>
            </td>
          </tr>
        `).join('');
      }
    }
  }

  window.selectClosingDateFromHistory = function (businessDate) {
    const input = document.getElementById('closingBusinessDateInput');
    if (input) input.value = businessDate;
    loadDailyClosingPreview();
  };

  window.updateClosingVariancePreview = function () {
    const actualVal = Number(document.getElementById('clsActualCountedCashInput')?.value || 0);
    const variance = Math.round((actualVal - currentClosingExpectedCash) * 100) / 100;
    const el = document.getElementById('clsVarianceDisplay');
    if (el) {
      if (Math.abs(variance) < 0.009) {
        el.value = '0.00 EGP (مطابق تماماً ✅)';
        el.style.color = '#10b981';
      } else if (variance > 0) {
        el.value = `+${variance.toFixed(2)} EGP (فائض)`;
        el.style.color = '#38bdf8';
      } else {
        el.value = `${variance.toFixed(2)} EGP (عجز ⚠️)`;
        el.style.color = '#ef4444';
      }
    }
  };

  window.onDigitalConfirmedChange = function (input) {
    if (!input) return;
    const exp = Number(input.getAttribute('data-expected') || 0);
    const val = Number(input.value || 0);
    const disc = Math.round((val - exp) * 100) / 100;
    const tr = input.closest('tr');
    if (!tr) return;
    const discCell = tr.querySelector('.cls-dig-disc-cell');
    const statusCell = tr.querySelector('.cls-dig-status-cell');
    if (discCell) {
      discCell.textContent = `${disc > 0 ? '+' : ''}${formatEgp(disc)}`;
      discCell.style.color = Math.abs(disc) > 0.009 ? '#ef4444' : '#10b981';
    }
    if (statusCell) {
      if (Math.abs(disc) > 0.009) {
        statusCell.innerHTML = '<span class="badge badge-void">⚠️ فرق مطابقة</span>';
      } else if (exp > 0) {
        statusCell.innerHTML = '<span class="badge badge-paid">✅ تأكيد بنكي ومطابق</span>';
      } else {
        statusCell.innerHTML = '<span class="badge">📝 مسجل بالبوز</span>';
      }
    }
  };

  window.submitDailyClosingForm = async function (event) {
    event.preventDefault();
    const businessDate = document.getElementById('closingBusinessDateInput')?.value || getLocalTodayDateStr();
    const actualCountedCash = Number(document.getElementById('clsActualCountedCashInput')?.value);
    const varianceReason = document.getElementById('clsVarianceReasonInput')?.value?.trim() || '';
    const operator = document.getElementById('clsOperatorInput')?.value?.trim() || 'admin';
    const notes = document.getElementById('clsNotesInput')?.value?.trim() || '';

    const variance = Math.round((actualCountedCash - currentClosingExpectedCash) * 100) / 100;
    if (Math.abs(variance) > 0.009 && !varianceReason) {
      alert('⚠️ يوجد فرق في جرد الخزنة عند الإغلاق. يرجى إدخال سبب الفرق للمتابعة.');
      return;
    }

    // Gather digital reconciliation confirmations
    const digitalInputs = document.querySelectorAll('.cls-dig-conf-input');
    const digitalReconciliation = [];
    digitalInputs.forEach(inp => {
      const m = inp.getAttribute('data-method');
      const exp = Number(inp.getAttribute('data-expected') || 0);
      const conf = Number(inp.value || 0);
      const disc = Math.round((conf - exp) * 100) / 100;
      digitalReconciliation.push({
        method: m,
        expected: exp,
        confirmedAmount: conf,
        discrepancy: disc,
        status: Math.abs(disc) < 0.009 ? 'reconciled' : 'discrepancy'
      });
    });

    try {
      const res = await fetch('/api/financial/daily-closing/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessDate, actualCountedCash, varianceReason, notes, operator, digitalReconciliation })
      });
      const json = await res.json();
      if (json.success) {
        alert(`✅ ${json.message}`);
        await loadFinancialLedger();
      } else {
        alert(`❌ ${json.message || 'تعذر إتمام إغلاق اليومية'}`);
      }
    } catch (e) {
      alert(`❌ خطأ: ${e.message}`);
    }
  };

  window.openReopenClosingModal = function () {
    const businessDate = document.getElementById('closingBusinessDateInput')?.value || getLocalTodayDateStr();
    const label = document.getElementById('reopenModalDateLabel');
    if (label) label.textContent = `تاريخ اليومية: ${businessDate}`;
    const reasonInput = document.getElementById('reopenReasonInput');
    if (reasonInput) reasonInput.value = '';
    const modal = document.getElementById('reopenClosingModal');
    if (modal) modal.classList.remove('hidden');
    syncBodyModalLock();
  };

  window.closeReopenClosingModal = function () {
    const modal = document.getElementById('reopenClosingModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
  };

  window.submitReopenClosingForm = async function (event) {
    event.preventDefault();
    const businessDate = document.getElementById('closingBusinessDateInput')?.value || getLocalTodayDateStr();
    const reason = document.getElementById('reopenReasonInput')?.value?.trim() || '';
    const operator = document.getElementById('reopenOperatorInput')?.value?.trim() || 'admin';

    try {
      const res = await fetch('/api/financial/daily-closing/reopen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessDate, reason, operator })
      });
      const json = await res.json();
      if (json.success) {
        alert(`✅ ${json.message}`);
        closeReopenClosingModal();
        await loadFinancialLedger();
      } else {
        alert(`❌ ${json.message || 'تعذر إعادة فتح اليومية'}`);
      }
    } catch (e) {
      alert(`❌ خطأ: ${e.message}`);
    }
  };

  window.printDailyClosingReport = function () {
    const businessDate = document.getElementById('closingBusinessDateInput')?.value || getLocalTodayDateStr();
    const billed = document.getElementById('clsReviewBilled')?.textContent || '0.00 EGP';
    const collected = document.getElementById('clsReviewCollected')?.textContent || '0.00 EGP';
    const cash = document.getElementById('clsReviewCash')?.textContent || '0.00 EGP';
    const instapay = document.getElementById('clsReviewInstapay')?.textContent || '0.00 EGP';
    const bankTransfer = document.getElementById('clsReviewBankTransfer')?.textContent || '0.00 EGP';
    const cards = document.getElementById('clsReviewCard')?.textContent || '0.00 EGP';
    const wallets = document.getElementById('clsReviewWallets')?.textContent || '0.00 EGP';
    const otherDig = document.getElementById('clsReviewOther')?.textContent || '0.00 EGP';
    const unclassified = document.getElementById('clsReviewUnclassified')?.textContent || '0.00 EGP';
    const refunds = document.getElementById('clsReviewRefunds')?.textContent || '0.00 EGP';
    const outstanding = document.getElementById('clsReviewOutstanding')?.textContent || '0.00 EGP';
    const drinks = document.getElementById('clsReviewDrinksFood')?.textContent || '0.00 EGP';
    const exp = document.getElementById('clsReviewExpenses')?.textContent || '0.00 EGP';
    const net = document.getElementById('clsReviewNet')?.textContent || '0.00 EGP';
    const expCash = document.getElementById('clsExpectedCash')?.textContent || '0.00 EGP';
    const actCash = document.getElementById('clsActualCountedCashInput')?.value || '0.00';
    const closingInsta = document.getElementById('clsClosingInstapay')?.textContent || '0.00 EGP';
    const totalTreasuryFunds = document.getElementById('clsTotalTreasuryFunds')?.textContent || '0.00 EGP';

    const w = window.open('', '_blank', 'width=720,height=800');
    if (!w) {
      alert('يرجى السماح بالنوافذ المنبثقة لطباعة تقرير إغلاق اليومية.');
      return;
    }
    w.document.write(`
      <html dir="rtl" lang="ar">
      <head>
        <title>تقرير إغلاق يومية الخزنة - ${businessDate}</title>
        <style>
          body { font-family: Tahoma, Arial, sans-serif; padding: 24px; color: #111; }
          h1 { margin: 0 0 8px; }
          table { width: 100%; border-collapse: collapse; margin-top: 16px; }
          th, td { border: 1px solid #ccc; padding: 10px; text-align: right; }
          th { background: #f1f5f9; }
        </style>
      </head>
      <body>
        <h1>MIX POINT — تقرير إغلاق يومية الخزنة والمطابقة</h1>
        <p><strong>تاريخ اليومية:</strong> ${businessDate} | <strong>وقت الطباعة:</strong> ${new Date().toLocaleString('ar-EG')}</p>
        <table>
          <tr><th>البيان المالي</th><th>القيمة</th></tr>
          <tr><td>إجمالي الفواتير الصادرة (Billed)</td><td>${billed}</td></tr>
          <tr><td>إجمالي المبالغ المحصلة (Total Collected)</td><td><strong>${collected}</strong></td></tr>
          <tr><td>💵 إيرادات الكاش المحصلة (Cash Collected)</td><td><strong>${cash}</strong></td></tr>
          <tr><td>⚡ إيرادات إنستا باي (InstaPay)</td><td><strong>${instapay}</strong></td></tr>
          <tr><td>🏛️ تحويلات بنكية (Bank Transfer)</td><td>${bankTransfer}</td></tr>
          <tr><td>💳 بطاقات بنكية (Cards)</td><td>${cards}</td></tr>
          <tr><td>📱 محافظ إلكترونية (Digital Wallets)</td><td>${wallets}</td></tr>
          <tr><td>🌐 طرق رقمية أخرى (Other Digital)</td><td>${otherDig}</td></tr>
          <tr><td>❓ مدفوعات غير مصنفة (Unclassified)</td><td>${unclassified}</td></tr>
          <tr><td>↩️ إجمالي المرتجعات (Refunds)</td><td>${refunds}</td></tr>
          <tr><td>⏳ مبالغ وفواتير مستحقة (Outstanding)</td><td>${outstanding}</td></tr>
          <tr><td>☕ إيرادات المشروبات والأطعمة</td><td>${drinks}</td></tr>
          <tr><td>💸 إجمالي المصروفات والسحوبات</td><td>${exp}</td></tr>
          <tr><td><strong>📈 صافي إيراد اليومية (Net Revenue)</strong></td><td><strong>${net}</strong></td></tr>
          <tr><td>الرصيد النقدي المتوقع بالخزنة (Expected Physical Cash)</td><td><strong>${expCash}</strong></td></tr>
          <tr><td>⚡ رصيد إنستا باي المحصل (InstaPay Balance)</td><td><strong>${closingInsta}</strong></td></tr>
          <tr><td>💰 إجمالي أموال الخزينة المتاحة (Total Treasury Funds)</td><td><strong>${totalTreasuryFunds}</strong></td></tr>
          <tr><td>النقدية الفعلية المعدودة بالخزنة (Actual Cash Counted)</td><td><strong>${Number(actCash).toFixed(2)} EGP</strong></td></tr>
        </table>
      </body>
      </html>
    `);
    w.document.close();
  };

  // Visual Financial Charts
  window.switchFinTrendMode = function (mode) {
    currentFinTrendMode = mode;
    const labels = { day: 'يومياً', week: 'أسبوعياً', month: 'شهرياً' };
    const lblEl = document.getElementById('finTrendModeLabel');
    if (lblEl) lblEl.textContent = labels[mode] || 'يومياً';

    const tabs = document.querySelectorAll('#finChartPeriodTabs .sub-tab-btn');
    tabs.forEach((btn, idx) => {
      btn.classList.toggle('active', (idx === 0 && mode === 'day') || (idx === 1 && mode === 'week') || (idx === 2 && mode === 'month'));
    });

    if (cachedFinDashboardData && cachedFinDashboardData.charts) {
      renderFinancialCharts(cachedFinDashboardData.charts);
    }
  };

  function renderFinancialCharts(charts) {
    if (!charts) return;

    // 1. Revenue Trend (Day / Week / Month)
    const revContainer = document.getElementById('chartRevenueTrend');
    if (revContainer) {
      const series = currentFinTrendMode === 'week'
        ? (charts.revenueByWeek || [])
        : (currentFinTrendMode === 'month' ? (charts.revenueByMonth || []) : (charts.revenueByDay || []));
      const keyName = currentFinTrendMode === 'week' ? 'weekStart' : (currentFinTrendMode === 'month' ? 'month' : 'date');

      if (series.length === 0) {
        revContainer.innerHTML = '<div class="loading-cell" style="width:100%;">لا توجد حركات مالية في هذه الفترة</div>';
      } else {
        const maxVal = Math.max(1, ...series.map(item => Math.max(item.billed || 0, item.collected || 0)));
        revContainer.innerHTML = series.slice(-14).map(item => {
          const val = Number(item.collected || item.billed || 0);
          const pct = Math.max(6, Math.round((val / maxVal) * 100));
          const rawKey = item[keyName] || item.week || item.date || '';
          const label = String(rawKey).slice(-5);
          return `
            <div class="fin-vbar-col" title="${rawKey}: المفوتر ${formatEgp(item.billed)} | المحصل ${formatEgp(item.collected)}">
              <span class="fin-vbar-val">${Math.round(val)}</span>
              <div class="fin-vbar-fill emerald" style="height:${pct}%;"></div>
              <span class="fin-vbar-label">${label}</span>
            </div>
          `;
        }).join('');
      }
    }

    // 2. Cash vs InstaPay vs Other
    const pmContainer = document.getElementById('chartCashVsInstapay');
    if (pmContainer) {
      const rawCvi = charts.cashVsInstapay;
      const cviMap = Array.isArray(rawCvi)
        ? {
            cash: rawCvi.find(x => x.method === 'cash')?.amount || 0,
            instapay: rawCvi.find(x => x.method === 'instapay')?.amount || 0,
            other: rawCvi.find(x => x.method === 'other')?.amount || 0
          }
        : (rawCvi || { cash: 0, instapay: 0, other: 0 });
      const total = Math.max(1, (cviMap.cash || 0) + (cviMap.instapay || 0) + (cviMap.other || 0));
      const items = [
        { label: '💵 كاش (Cash)', val: cviMap.cash || 0, color: '#10b981' },
        { label: '⚡ إنستا باي (InstaPay)', val: cviMap.instapay || 0, color: '#a855f7' },
        { label: '💳 طرق أخرى / غير مصنف', val: cviMap.other || 0, color: '#3b82f6' }
      ];
      pmContainer.innerHTML = items.map(it => {
        const pct = Math.round((it.val / total) * 100);
        return `
          <div class="fin-hbar-row">
            <div class="fin-hbar-meta">
              <span>${it.label}</span>
              <strong>${formatEgp(it.val)} (${pct}%)</strong>
            </div>
            <div class="fin-hbar-track">
              <div class="fin-hbar-fill" style="width:${Math.max(2, pct)}%; background:${it.color};"></div>
            </div>
          </div>
        `;
      }).join('');
    }

    // 3. Session Revenue vs Drinks & Food Revenue
    const svdContainer = document.getElementById('chartSessionVsDrinks');
    if (svdContainer) {
      const rawSvd = charts.sessionVsDrinks;
      const svdMap = Array.isArray(rawSvd)
        ? {
            sessionRevenue: rawSvd.find(x => x.category === 'sessions')?.amount || 0,
            drinksRevenue: rawSvd.find(x => x.category === 'drinks_food')?.amount || 0,
            additionalServices: rawSvd.find(x => x.category === 'services')?.amount || 0
          }
        : (rawSvd || { sessionRevenue: 0, drinksRevenue: 0, additionalServices: 0 });
      const total = Math.max(1, (svdMap.sessionRevenue || 0) + (svdMap.drinksRevenue || 0) + (svdMap.additionalServices || 0));
      const items = [
        { label: '⏱️ إيرادات الجلسات', val: svdMap.sessionRevenue || 0, color: '#06b6d4' },
        { label: '☕ المشروبات والأطعمة', val: svdMap.drinksRevenue || 0, color: '#10b981' },
        { label: '📶 خدمات إضافية (Wi-Fi)', val: svdMap.additionalServices || 0, color: '#6366f1' }
      ];
      svdContainer.innerHTML = items.map(it => {
        const pct = Math.round((it.val / total) * 100);
        return `
          <div class="fin-hbar-row">
            <div class="fin-hbar-meta">
              <span>${it.label}</span>
              <strong>${formatEgp(it.val)} (${pct}%)</strong>
            </div>
            <div class="fin-hbar-track">
              <div class="fin-hbar-fill" style="width:${Math.max(2, pct)}%; background:${it.color};"></div>
            </div>
          </div>
        `;
      }).join('');
    }

    // 4. Top Products Ranking
    const prodContainer = document.getElementById('chartTopProducts');
    if (prodContainer) {
      const rank = (charts.productSalesRanking || []).slice(0, 5);
      if (rank.length === 0) {
        prodContainer.innerHTML = '<div class="loading-cell">لا توجد مبيعات أصناف في هذه الفترة</div>';
      } else {
        const maxRev = Math.max(1, ...rank.map(p => p.revenue || 0));
        prodContainer.innerHTML = rank.map(p => {
          const pct = Math.round(((p.revenue || 0) / maxRev) * 100);
          return `
            <div class="fin-hbar-row">
              <div class="fin-hbar-meta">
                <span><strong>${p.name}</strong> (${p.quantitySold ?? p.quantity ?? 0} وحدة)</span>
                <strong>${formatEgp(p.revenue)}</strong>
              </div>
              <div class="fin-hbar-track">
                <div class="fin-hbar-fill" style="width:${Math.max(4, pct)}%;"></div>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    // 5. Expenses Over Time
    const expContainer = document.getElementById('chartExpensesTrend');
    if (expContainer) {
      const expSeries = (charts.expensesOverTime || []).filter(e => (e.expenses ?? e.amount ?? 0) > 0);
      if (expSeries.length === 0) {
        expContainer.innerHTML = '<div class="loading-cell" style="width:100%;">لا توجد مصروفات مسجلة في هذه الفترة</div>';
      } else {
        const maxExp = Math.max(1, ...expSeries.map(e => e.expenses ?? e.amount ?? 0));
        expContainer.innerHTML = expSeries.slice(-12).map(e => {
          const val = Number(e.expenses ?? e.amount ?? 0);
          const pct = Math.max(6, Math.round((val / maxExp) * 100));
          return `
            <div class="fin-vbar-col" title="${e.date}: ${formatEgp(val)}">
              <span class="fin-vbar-val">${Math.round(val)}</span>
              <div class="fin-vbar-fill orange" style="height:${pct}%;"></div>
              <span class="fin-vbar-label">${String(e.date).slice(-5)}</span>
            </div>
          `;
        }).join('');
      }
    }

    // 6. Daily Cash Balance
    const cashBalContainer = document.getElementById('chartDailyCashBalance');
    if (cashBalContainer) {
      const cashSeries = charts.dailyCashBalance || [];
      if (cashSeries.length === 0) {
        cashBalContainer.innerHTML = '<div class="loading-cell" style="width:100%;">لا توجد حركات نقدية في هذه الفترة</div>';
      } else {
        const maxBal = Math.max(1, ...cashSeries.map(c => Math.abs(c.expectedCashBalance ?? c.netCashFlow ?? c.cashCollected ?? 0)));
        cashBalContainer.innerHTML = cashSeries.slice(-12).map(c => {
          const val = Number(c.expectedCashBalance ?? c.netCashFlow ?? c.cashCollected ?? 0);
          const pct = Math.max(6, Math.round((Math.abs(val) / maxBal) * 100));
          return `
            <div class="fin-vbar-col" title="${c.date}: رصيد الكاش ${formatEgp(val)}">
              <span class="fin-vbar-val">${Math.round(val)}</span>
              <div class="fin-vbar-fill" style="height:${pct}%;"></div>
              <span class="fin-vbar-label">${String(c.date).slice(-5)}</span>
            </div>
          `;
        }).join('');
      }
    }
  }

  // Render Invoices (with exact 9 columns), Payments, and General Ledger Tables
  window.renderCurrentFinTables = function () {
    if (!cachedFinDashboardData) return;
    const d = cachedFinDashboardData;
    const sortBy = document.getElementById('finSortSelect')?.value || 'date_desc';

    const sortRows = (arr, dateField, amountField) => {
      const copy = [...(arr || [])];
      copy.sort((a, b) => {
        if (sortBy === 'amount_desc') return (Number(b[amountField]) || 0) - (Number(a[amountField]) || 0);
        if (sortBy === 'amount_asc') return (Number(a[amountField]) || 0) - (Number(b[amountField]) || 0);
        const ta = new Date(a[dateField] || 0).getTime();
        const tb = new Date(b[dateField] || 0).getTime();
        return sortBy === 'date_asc' ? ta - tb : tb - ta;
      });
      return copy;
    };

    // 1. Invoices Table (9 columns)
    const invoices = sortRows(d.invoices || [], 'createdAt', 'totalAmount');
    const invoicesTbody = document.getElementById('finInvoicesTableBody');
    const paginationEl = document.getElementById('finInvoicesPagination');

    if (invoicesTbody) {
      if (invoices.length === 0) {
        invoicesTbody.innerHTML = '<tr><td colspan="9" class="loading-cell">لا توجد فواتير مطابقة للفلاتر المحددة</td></tr>';
        if (paginationEl) paginationEl.innerHTML = '';
      } else {
        const totalPages = Math.max(1, Math.ceil(invoices.length / FIN_INVOICES_PER_PAGE));
        if (currentFinInvoicesPage > totalPages) currentFinInvoicesPage = totalPages;
        const startIdx = (currentFinInvoicesPage - 1) * FIN_INVOICES_PER_PAGE;
        const pageItems = invoices.slice(startIdx, startIdx + FIN_INVOICES_PER_PAGE);

        invoicesTbody.innerHTML = pageItems.map(inv => {
          const remaining = Math.max(0, Math.round(((inv.totalAmount || 0) - (inv.paidAmount || 0)) * 100) / 100);
          const isVoid = inv.status === 'voided' || inv.status === 'void';
          const isPaid = inv.status === 'paid' || (!isVoid && remaining <= 0 && (inv.totalAmount > 0 || inv.paidAmount > 0));
          const isPartial = !isPaid && !isVoid && (inv.paidAmount > 0);

          const custDisplay = inv.customerName
            ? `<span style="font-weight:600;">${inv.customerName}</span>` + (inv.customerPhone ? `<div style="font-size:11px; color:var(--text-muted);">${inv.customerPhone}</div>` : '')
            : `<code>${inv.customerId || '--'}</code>`;

          const sessionBreakdown = `
            <div style="font-size:12px;">
              <span>⏱️ ${inv.durationMinutes || 0} دقيقة (${(inv.timeCost || 0).toFixed(2)} EGP)</span>
              ${(inv.orderCharges > 0) ? `<span style="margin-right:6px; color:var(--accent-cyan);">☕ طلبات: ${(inv.orderCharges).toFixed(2)} EGP</span>` : ''}
              ${(inv.discount > 0) ? `<span style="margin-right:6px; color:#f59e0b;">🏷️ خصم: ${(inv.discount).toFixed(2)} EGP</span>` : ''}
            </div>
          `;

          const methodSummary = (inv.paidAmount > 0 && inv.paymentMethod)
            ? `<div style="margin-top:3px;">${formatPaymentMethodBadge(inv.paymentMethod)}</div>`
            : '';

          return `
            <tr class="${isVoid ? 'row-voided' : ''}">
              <td>
                <a href="javascript:void(0)" onclick="openFinTransactionDetails('${inv.id}')" title="عرض التفاصيل الكاملة للفاتورة">
                  <strong class="ticket-badge">${inv.invoiceNumber || inv.id}</strong>
                </a>
              </td>
              <td><span style="font-size:12px;">${formatUiDateTime(inv.createdAt)}</span></td>
              <td><a href="javascript:void(0)" onclick="viewCustomerHistory('${inv.customerId}')">${custDisplay}</a></td>
              <td>${sessionBreakdown}</td>
              <td><strong>${(inv.totalAmount || 0).toFixed(2)} EGP</strong></td>
              <td>
                <span style="color: var(--accent-emerald); font-weight:600;">${(inv.paidAmount || 0).toFixed(2)} EGP</span>
                ${methodSummary}
              </td>
              <td><span style="color: ${remaining > 0 ? 'var(--accent-red)' : 'var(--text-muted)'}; font-weight: bold;">${remaining.toFixed(2)} EGP</span></td>
              <td>
                <span class="badge ${isVoid ? 'badge-void' : (isPaid ? 'badge-paid' : (isPartial ? 'badge-partial' : 'badge-unpaid'))}">
                  ${isVoid ? '🚫 ملغاة (Void)' : (isPaid ? '✅ مسددة بالكامل' : (isPartial ? '⏳ مسددة جزئياً' : '⚠️ غير مسددة'))}
                </span>
              </td>
              <td>
                <div class="btn-group-row">
                  <button type="button" class="btn-sm btn-secondary" onclick="openFinTransactionDetails('${inv.id}')" title="تفاصيل الفاتورة والمدفوعات">
                    🔍 تفاصيل
                  </button>
                  <button type="button" class="btn-sm btn-secondary" onclick="previewHistoricalReceiptModal('${inv.id}')" title="معاينة وطباعة الإيصال">
                    🖨️ إيصال
                  </button>
                  ${(!isPaid && !isVoid && remaining > 0) ? `
                    <button type="button" class="btn-sm btn-primary" onclick="openRecordPaymentModal('${inv.id}')" title="سداد الفاتورة">
                      💵 سداد
                    </button>
                  ` : ''}
                  ${!isVoid ? `
                    <button type="button" class="btn-sm btn-danger" onclick="openVoidInvoiceModal('${inv.id}')" title="إلغاء الفاتورة وعكس قيودها">
                      🚫 إلغاء
                    </button>
                  ` : ''}
                </div>
              </td>
            </tr>
          `;
        }).join('');

        if (paginationEl) {
          paginationEl.innerHTML = `
            <span>إجمالي الفواتير المطابقة: <strong>${invoices.length}</strong> (صفحة ${currentFinInvoicesPage} من ${totalPages})</span>
            <div style="display:flex; gap:6px;">
              <button type="button" class="btn-sm btn-secondary" ${currentFinInvoicesPage <= 1 ? 'disabled' : ''} onclick="changeFinInvoicesPage(-1)">السابق</button>
              <button type="button" class="btn-sm btn-secondary" ${currentFinInvoicesPage >= totalPages ? 'disabled' : ''} onclick="changeFinInvoicesPage(1)">التالي</button>
            </div>
          `;
        }
      }
    }

    // 2. Collected Payments Table
    const payments = sortRows(d.payments || [], 'paidAt', 'amount');
    const paymentsTbody = document.getElementById('finPaymentsTableBody');
    if (paymentsTbody) {
      if (payments.length === 0) {
        paymentsTbody.innerHTML = '<tr><td colspan="10" class="loading-cell">لا توجد مدفوعات محصلة مطابقة للفلاتر المحددة</td></tr>';
      } else {
        paymentsTbody.innerHTML = payments.map(p => `
          <tr class="${p.status === 'refunded' ? 'row-voided' : ''}">
            <td><code>${p.id}</code></td>
            <td><a href="javascript:void(0)" onclick="openFinTransactionDetails('${p.invoiceId}')"><strong>${p.invoiceNumber || p.invoiceId}</strong></a></td>
            <td style="font-size:12px;">${formatUiDateTime(p.paidAt)}</td>
            <td>${p.customerName ? `${p.customerName} (${p.customerId})` : (p.customerId || '--')}</td>
            <td><strong style="color:var(--accent-emerald);">${formatEgp(p.amount)}</strong></td>
            <td>${formatPaymentMethodBadge(p.paymentMethod)}</td>
            <td><code>${p.referenceNumber || '--'}</code></td>
            <td><code>${p.operator || 'reception-desk'}</code></td>
            <td><span class="badge ${(p.status === 'completed' || p.status === 'valid') ? 'badge-paid' : 'badge-void'}">${(p.status === 'completed' || p.status === 'valid') ? '✅ محصل' : '↩️ مسترد'}</span></td>
            <td><button type="button" class="btn-sm btn-secondary" onclick="openFinTransactionDetails('${p.invoiceId || p.id}')">🔍 عرض</button></td>
          </tr>
        `).join('');
      }
    }

    // 3. General Ledger Table
    const entries = sortRows(d.ledger || [], 'timestamp', 'amount');
    const ledgerTbody = document.getElementById('finLedgerTableBody');
    if (ledgerTbody) {
      if (entries.length === 0) {
        ledgerTbody.innerHTML = '<tr><td colspan="9" class="loading-cell">لا توجد قيود مسجلة في دفتر اليومية</td></tr>';
      } else {
        ledgerTbody.innerHTML = entries.map(e => `
          <tr>
            <td><a href="javascript:void(0)" onclick="openFinTransactionDetails('${e.id}')"><code>${e.id}</code></a></td>
            <td>${formatUiDateTime(e.timestamp)}</td>
            <td><span class="badge">${e.transactionType}</span></td>
            <td>${e.description}</td>
            <td><strong>${(e.amount || 0).toFixed(2)} EGP</strong></td>
            <td><span style="color: ${e.direction === 'credit' ? 'var(--accent-emerald)' : 'var(--accent-cyan)'}; font-weight: bold;">${e.direction === 'credit' ? 'دائن (Credit)' : 'مدين (Debit)'}</span></td>
            <td>${e.customerId ? `<a href="javascript:void(0)" onclick="viewCustomerHistory('${e.customerId}')">${e.customerId}</a>` : '--'}</td>
            <td>${e.invoiceId ? `<a href="javascript:void(0)" onclick="openFinTransactionDetails('${e.invoiceId}')">${e.invoiceId}</a>` : (e.sessionId || '--')}</td>
            <td><span class="badge ${e.status === 'posted' ? 'badge-paid' : 'badge-void'}">${e.status}</span></td>
          </tr>
        `).join('');
      }
    }
  };

  window.changeFinInvoicesPage = function (delta) {
    currentFinInvoicesPage = Math.max(1, currentFinInvoicesPage + delta);
    renderCurrentFinTables();
  };

  window.switchFinSubTab = function (tab) {
    document.querySelectorAll('#finSecTransactions .sub-tab-btn').forEach((btn, idx) => {
      btn.classList.toggle('active',
        (idx === 0 && tab === 'invoices') ||
        (idx === 1 && tab === 'payments') ||
        (idx === 2 && tab === 'ledger')
      );
    });
    const subInv = document.getElementById('finSubInvoices');
    const subPay = document.getElementById('finSubPayments');
    const subLed = document.getElementById('finSubLedger');
    if (subInv) subInv.classList.toggle('hidden', tab !== 'invoices');
    if (subPay) subPay.classList.toggle('hidden', tab !== 'payments');
    if (subLed) subLed.classList.toggle('hidden', tab !== 'ledger');
  };

  // Full Transaction / Invoice Details Inspector Modal
  window.openFinTransactionDetails = async function (txOrInvoiceId) {
    if (!txOrInvoiceId) return;
    const modal = document.getElementById('finTransactionDetailsModal');
    const body = document.getElementById('txDetailsBody');
    const idLabel = document.getElementById('txDetailsIdLabel');
    const statusBadge = document.getElementById('txDetailsStatusBadge');
    if (idLabel) idLabel.textContent = txOrInvoiceId;
    if (body) body.innerHTML = '<div class="loading-cell">جارِ جلب السجل المحاسبي الكامل...</div>';
    if (modal) modal.classList.remove('hidden');
    syncBodyModalLock();

    try {
      const res = await fetch(`/api/financial/transactions/${encodeURIComponent(txOrInvoiceId)}/details`);
      const json = await res.json();
      if (!json.success || !json.data) {
        throw new Error(json.message || 'تعذر العثور على تفاصيل المعاملة');
      }
      const d = json.data;
      const inv = d.invoice;
      if (statusBadge) {
        statusBadge.textContent = inv ? inv.status : d.type;
        statusBadge.className = `badge ${inv && inv.status === 'paid' ? 'badge-paid' : 'badge-cyan'}`;
      }

      const paymentsHtml = (d.payments || []).length === 0
        ? '<p style="color:var(--text-muted);font-size:13px;">لا توجد دفعات مسجلة بعد لهذه الفاتورة.</p>'
        : `
          <table class="data-table fin-compact-table">
            <thead>
              <tr><th>رقم الدفعة</th><th>التاريخ</th><th>المبلغ</th><th>طريقة الدفع</th><th>المرجع</th><th>الموظف</th><th>الحالة</th></tr>
            </thead>
            <tbody>
              ${d.payments.map(p => `
                <tr>
                  <td><code>${p.id}</code></td>
                  <td>${formatUiDateTime(p.paidAt)}</td>
                  <td><strong style="color:var(--accent-emerald);">${formatEgp(p.amount)}</strong></td>
                  <td>${formatPaymentMethodBadge(p.paymentMethod)}</td>
                  <td><code>${p.referenceNumber || '--'}</code></td>
                  <td><code>${p.operator || '--'}</code></td>
                  <td><span class="badge ${(p.status === 'completed' || p.status === 'valid') ? 'badge-paid' : 'badge-void'}">${p.status}</span></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `;

      const ordersList = (d.session && d.session.orders) || (inv && inv.orders) || d.orders || [];
      const ordersHtml = ordersList.length === 0
        ? '<p style="color:var(--text-muted);font-size:13px;">لا توجد طلبات مشروبات أو أطعمة مرتبطة بهذه الجلسة.</p>'
        : `
          <table class="data-table fin-compact-table">
            <thead>
              <tr><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th><th>الوقت</th></tr>
            </thead>
            <tbody>
              ${ordersList.map(o => `
                <tr>
                  <td><strong>${o.name || o.item || '--'}</strong></td>
                  <td>${o.quantity}</td>
                  <td>${formatEgp(o.price ?? o.unitPrice ?? 0)}</td>
                  <td><strong>${formatEgp(o.totalAmount ?? ((o.price || 0) * (o.quantity || 1)))}</strong></td>
                  <td>${formatUiDateTime(o.timestamp || o.orderTime)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `;

      const ledgerList = d.relatedLedgerEntries || d.ledgerEntries || [];
      const ledgerHtml = ledgerList.length === 0
        ? '<p style="color:var(--text-muted);font-size:13px;">لا توجد قيود يومية مرتبطة.</p>'
        : `
          <table class="data-table fin-compact-table">
            <thead>
              <tr><th>رقم القيد</th><th>الوقت</th><th>النوع</th><th>المبلغ</th><th>مدين/دائن</th><th>البيان</th></tr>
            </thead>
            <tbody>
              ${ledgerList.map(l => `
                <tr>
                  <td><code>${l.id}</code></td>
                  <td>${formatUiDateTime(l.timestamp)}</td>
                  <td><span class="badge">${l.transactionType}</span></td>
                  <td><strong>${formatEgp(l.amount)}</strong></td>
                  <td>${l.direction === 'credit' ? 'دائن (Credit)' : 'مدين (Debit)'}</td>
                  <td>${l.description}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `;

      if (body) {
        body.innerHTML = `
          ${inv ? `
            <div class="fin-breakdown-box" style="margin-bottom:14px;">
              <div class="fin-row"><span>رقم الفاتورة:</span><strong>${inv.invoiceNumber} (${inv.id})</strong></div>
              <div class="fin-row"><span>العميل:</span><strong>${inv.customerName || '--'} (${inv.customerId || '--'})</strong></div>
              <div class="fin-row"><span>تاريخ الإصدار:</span><strong>${formatUiDateTime(inv.createdAt)}</strong></div>
              <div class="fin-row"><span>رسوم الجلسة (${inv.durationMinutes || 0} دقيقة):</span><strong>${formatEgp(inv.timeCost)}</strong></div>
              <div class="fin-row"><span>طلبات المشروبات والأطعمة:</span><strong>${formatEgp(inv.orderCharges)}</strong></div>
              <div class="fin-row"><span>خدمات إضافية (واي فاي):</span><strong>${formatEgp(inv.wifiFee)}</strong></div>
              <div class="fin-row"><span>الخصم الممنوح:</span><strong>${formatEgp(inv.discount)}</strong></div>
              <div class="fin-row"><span>إجمالي الفاتورة الصافي:</span><strong>${formatEgp(inv.totalAmount)}</strong></div>
              <div class="fin-row"><span>إجمالي المسدد الفعلي:</span><strong style="color:var(--accent-emerald);">${formatEgp(inv.paidAmount)}</strong></div>
              <div class="fin-row highlight-due"><span>المتبقي:</span><strong>${formatEgp(inv.remainingAmount)}</strong></div>
            </div>
          ` : ''}
          <h4 style="margin:12px 0 6px;">💳 تفصيل الدفعات المحصلة (Payment Components)</h4>
          ${paymentsHtml}
          <h4 style="margin:14px 0 6px;">☕ الأصناف والطلبات المرتبطة (Session Orders)</h4>
          ${ordersHtml}
          <h4 style="margin:14px 0 6px;">🏛️ قيود دفتر الأستاذ المرتبطة (Audit & Ledger Trail)</h4>
          ${ledgerHtml}
        `;
      }
    } catch (e) {
      if (body) body.innerHTML = `<div class="order-summary-alert">❌ ${e.message}</div>`;
    }
  };

  window.closeFinTransactionDetailsModal = function () {
    const modal = document.getElementById('finTransactionDetailsModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
  };

  // Quick Amount Fill Helpers & Split Payment Modal Logic
  let currentModalInvoiceRemaining = 0;
  window.setPayAmountFull = function () {
    const payInput = document.getElementById('payAmountInput');
    if (payInput && currentModalInvoiceRemaining > 0) {
      payInput.value = currentModalInvoiceRemaining.toFixed(2);
    }
  };

  window.setPayAmountFraction = function (fraction) {
    const payInput = document.getElementById('payAmountInput');
    if (payInput && currentModalInvoiceRemaining > 0) {
      const val = Math.max(0.01, Math.round(currentModalInvoiceRemaining * fraction * 100) / 100);
      payInput.value = val.toFixed(2);
    }
  };

  window.switchPayModalMode = function (mode) {
    const modeInput = document.getElementById('payModalModeInput');
    if (modeInput) modeInput.value = mode;

    const btnSingle = document.getElementById('btnPayModeSingle');
    const btnSplit = document.getElementById('btnPayModeSplit');
    const singleSec = document.getElementById('paySingleSection');
    const splitSec = document.getElementById('paySplitSection');
    const payInput = document.getElementById('payAmountInput');

    if (btnSingle) btnSingle.classList.toggle('active', mode === 'single');
    if (btnSplit) btnSplit.classList.toggle('active', mode === 'split');
    if (singleSec) singleSec.classList.toggle('hidden', mode !== 'single');
    if (splitSec) splitSec.classList.toggle('hidden', mode !== 'split');

    if (payInput) {
      payInput.required = (mode === 'single');
    }

    if (mode === 'split') {
      const container = document.getElementById('splitPaymentsRowsContainer');
      if (container && container.children.length === 0) {
        const half1 = Math.max(0.01, Math.round((currentModalInvoiceRemaining / 2) * 100) / 100);
        const half2 = Math.max(0, Math.round((currentModalInvoiceRemaining - half1) * 100) / 100);
        addSplitPaymentRow('cash', half1);
        addSplitPaymentRow('instapay', half2 > 0 ? half2 : half1);
      }
      updateSplitPaymentTotals();
    }
  };

  window.addSplitPaymentRow = function (defaultMethod = 'cash', defaultAmount = '') {
    const container = document.getElementById('splitPaymentsRowsContainer');
    if (!container) return;
    const row = document.createElement('div');
    row.className = 'split-pay-row';
    row.innerHTML = `
      <input type="number" class="time-input-field split-amount-input" step="any" min="0.01" placeholder="المبلغ (EGP)" value="${defaultAmount !== '' ? Number(defaultAmount).toFixed(2) : ''}" oninput="updateSplitPaymentTotals()">
      <select class="time-input-field split-method-select">
        <option value="cash" ${defaultMethod === 'cash' ? 'selected' : ''}>💵 كاش (Cash)</option>
        <option value="instapay" ${defaultMethod === 'instapay' ? 'selected' : ''}>⚡ إنستا باي (InstaPay)</option>
        <option value="bank_transfer" ${defaultMethod === 'bank_transfer' ? 'selected' : ''}>🏛️ تحويل بنكي (Bank Transfer)</option>
        <option value="vodafone_cash" ${defaultMethod === 'vodafone_cash' ? 'selected' : ''}>📱 فودافون كاش</option>
        <option value="card" ${defaultMethod === 'card' ? 'selected' : ''}>💳 بطاقة بنكية</option>
        <option value="balance" ${defaultMethod === 'balance' ? 'selected' : ''}>🪙 رصيد العميل</option>
      </select>
      <input type="text" class="time-input-field split-ref-input" placeholder="رقم مرجع / تحويل">
      <button type="button" class="btn-sm btn-danger" onclick="this.parentElement.remove(); updateSplitPaymentTotals();" title="حذف الجزء">✖</button>
    `;
    container.appendChild(row);
    updateSplitPaymentTotals();
  };

  window.updateSplitPaymentTotals = function () {
    const rows = document.querySelectorAll('#splitPaymentsRowsContainer .split-pay-row');
    let sum = 0;
    rows.forEach(r => {
      const val = Number(r.querySelector('.split-amount-input')?.value || 0);
      if (val > 0) sum += val;
    });
    sum = Math.round(sum * 100) / 100;
    const remAfter = Math.round((currentModalInvoiceRemaining - sum) * 100) / 100;

    const totalEl = document.getElementById('splitTotalAllocated');
    const remEl = document.getElementById('splitRemainingAfter');
    if (totalEl) totalEl.textContent = `${sum.toFixed(2)} EGP`;
    if (remEl) {
      remEl.textContent = `${remAfter.toFixed(2)} EGP`;
      remEl.style.color = remAfter < -0.009 ? '#ef4444' : (remAfter === 0 ? '#10b981' : '#f59e0b');
    }
  };

  // Payment Recording Modal
  window.openRecordPaymentModal = async function (invoiceId) {
    const modal = document.getElementById('recordPaymentModal');
    const alertBox = document.getElementById('payModalAlert');
    const submitBtn = document.getElementById('btnSubmitPayment');
    const hiddenId = document.getElementById('payModalInvoiceIdInput');
    const payInput = document.getElementById('payAmountInput');
    const splitContainer = document.getElementById('splitPaymentsRowsContainer');

    if (hiddenId) hiddenId.value = invoiceId;
    if (alertBox) alertBox.classList.add('hidden');
    if (submitBtn) submitBtn.disabled = false;
    if (splitContainer) splitContainer.innerHTML = '';
    document.getElementById('payModalInvoiceId').textContent = invoiceId;
    switchPayModalMode('single');

    if (modal) modal.classList.remove('hidden');
    syncBodyModalLock();

    try {
      const res = await fetch(`/api/financial/invoices/${encodeURIComponent(invoiceId)}`);
      const result = await res.json();
      if (!result.success || !result.data) {
        throw new Error(result.message || 'تعذر تحميل بيانات الفاتورة');
      }

      const inv = result.data;
      const total = Number(inv.totalAmount || 0);
      const paid = Number(inv.paidAmount || 0);
      const remaining = Math.max(0, Math.round((total - paid) * 100) / 100);
      currentModalInvoiceRemaining = remaining;

      document.getElementById('payModalInvoiceId').textContent = inv.invoiceNumber || inv.id;
      document.getElementById('payModalCustName').textContent = inv.customerName ? `${inv.customerName} (${inv.customerId})` : (inv.customerId || '--');
      document.getElementById('payModalTotalBilled').textContent = `${total.toFixed(2)} EGP`;
      document.getElementById('payModalAlreadyPaid').textContent = `${paid.toFixed(2)} EGP`;
      document.getElementById('payModalRemaining').textContent = `${remaining.toFixed(2)} EGP`;

      const statusBadge = document.getElementById('payModalStatusBadge');
      if (statusBadge) {
        if (inv.status === 'voided') {
          statusBadge.textContent = 'ملغاة (Void)';
          statusBadge.className = 'badge badge-void';
          if (alertBox) {
            alertBox.textContent = '⚠️ لا يمكن سداد هذه الفاتورة نظراً لإلغائها وعكس قيودها مسبقاً.';
            alertBox.classList.remove('hidden');
          }
          if (submitBtn) submitBtn.disabled = true;
          if (payInput) payInput.disabled = true;
          return;
        } else if (remaining <= 0) {
          statusBadge.textContent = 'مسددة بالكامل';
          statusBadge.className = 'badge badge-paid';
          if (alertBox) {
            alertBox.textContent = '✅ هذه الفاتورة مسددة بالكامل ولا يوجد أي متبقي للدفع.';
            alertBox.classList.remove('hidden');
          }
          if (submitBtn) submitBtn.disabled = true;
          if (payInput) payInput.disabled = true;
          return;
        } else {
          statusBadge.textContent = inv.paidAmount > 0 ? 'مسددة جزئياً' : 'غير مسددة';
          statusBadge.className = inv.paidAmount > 0 ? 'badge badge-partial' : 'badge badge-unpaid';
        }
      }

      if (payInput) {
        payInput.disabled = false;
        payInput.step = 'any';
        payInput.min = '0.01';
        payInput.max = remaining.toFixed(2);
        payInput.value = remaining.toFixed(2);
        payInput.focus({ preventScroll: true });
      }
    } catch (err) {
      console.error('Error fetching invoice for payment:', err);
      if (alertBox) {
        alertBox.textContent = `❌ ${err.message}`;
        alertBox.classList.remove('hidden');
      }
    }
  };

  window.closeRecordPaymentModal = function () {
    const modal = document.getElementById('recordPaymentModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
  };

  window.submitRecordPayment = async function (event) {
    event.preventDefault();
    const hiddenId = document.getElementById('payModalInvoiceIdInput');
    const invoiceId = hiddenId?.value || document.getElementById('payModalInvoiceId').textContent;
    const mode = document.getElementById('payModalModeInput')?.value || 'single';
    const operator = document.getElementById('payOperatorInput')?.value || 'reception-desk';
    const notes = document.getElementById('payNotesInput')?.value || '';
    const referenceNumber = document.getElementById('payRefInput')?.value?.trim() || '';

    const alertBox = document.getElementById('payModalAlert');
    const submitBtn = document.getElementById('btnSubmitPayment');
    const submitBtnText = document.getElementById('btnSubmitPaymentText');

    let payload = {};

    if (mode === 'split') {
      const rows = document.querySelectorAll('#splitPaymentsRowsContainer .split-pay-row');
      const payments = [];
      let totalSplit = 0;
      rows.forEach(r => {
        const amt = Number(r.querySelector('.split-amount-input')?.value || 0);
        const method = r.querySelector('.split-method-select')?.value || 'cash';
        const ref = r.querySelector('.split-ref-input')?.value?.trim() || '';
        if (amt > 0) {
          payments.push({ amount: amt, paymentMethod: method, referenceNumber: ref || referenceNumber, notes });
          totalSplit += amt;
        }
      });
      totalSplit = Math.round(totalSplit * 100) / 100;
      if (payments.length === 0 || totalSplit <= 0) {
        if (alertBox) {
          alertBox.textContent = 'يرجى إدخال مبالغ صحيحة لأجزاء الدفع المقسم.';
          alertBox.classList.remove('hidden');
        }
        return;
      }
      if (currentModalInvoiceRemaining > 0 && totalSplit > (currentModalInvoiceRemaining + 0.009)) {
        if (alertBox) {
          alertBox.textContent = `إجمالي الدفعات المقسمة (${totalSplit.toFixed(2)} EGP) يتجاوز المتبقي المطلوب (${currentModalInvoiceRemaining.toFixed(2)} EGP).`;
          alertBox.classList.remove('hidden');
        }
        return;
      }
      payload = { payments, operator, notes };
    } else {
      const amountVal = document.getElementById('payAmountInput').value;
      const amount = Number(amountVal);
      const paymentMethod = document.getElementById('payMethodSelect').value;

      if (!amountVal || isNaN(amount) || amount <= 0) {
        if (alertBox) {
          alertBox.textContent = 'يرجى إدخال مبلغ صحيح أكبر من الصفر.';
          alertBox.classList.remove('hidden');
        } else {
          alert('يرجى إدخال مبلغ صحيح أكبر من الصفر.');
        }
        return;
      }

      if (currentModalInvoiceRemaining > 0 && amount > (currentModalInvoiceRemaining + 0.001)) {
        if (alertBox) {
          alertBox.textContent = `المبلغ المدخل (${amount.toFixed(2)} EGP) يتجاوز المتبقي المطلوب (${currentModalInvoiceRemaining.toFixed(2)} EGP).`;
          alertBox.classList.remove('hidden');
        } else {
          alert(`المبلغ يتجاوز المتبقي المطلوب (${currentModalInvoiceRemaining.toFixed(2)} EGP).`);
        }
        return;
      }

      payload = { amount, paymentMethod, referenceNumber, operator, notes };
    }

    try {
      if (submitBtn) submitBtn.disabled = true;
      if (submitBtnText) submitBtnText.textContent = '⏳ جاري تسجيل السداد...';
      if (alertBox) alertBox.classList.add('hidden');

      const res = await fetch(`/api/financial/invoices/${encodeURIComponent(invoiceId)}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await res.json();
      if (result.success) {
        alert(`✅ ${result.message || 'تم تسجيل السداد بنجاح بالخزينة!'}`);
        closeRecordPaymentModal();
        loadFinancialLedger();
        if (typeof loadedHistoryCustId !== 'undefined' && loadedHistoryCustId) {
          viewCustomerHistory(loadedHistoryCustId);
        }
      } else {
        const errorMsg = result.message || result.error || 'تعذر تسجيل الدفعة';
        if (alertBox) {
          alertBox.textContent = `❌ ${errorMsg}`;
          alertBox.classList.remove('hidden');
        } else {
          alert(`❌ ${errorMsg}`);
        }
      }
    } catch (err) {
      if (alertBox) {
        alertBox.textContent = `❌ خطأ في الاتصال: ${err.message}`;
        alertBox.classList.remove('hidden');
      } else {
        alert(`❌ خطأ في الاتصال: ${err.message}`);
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
      if (submitBtnText) submitBtnText.textContent = '💾 تأكيد وتسجيل الدفعة';
    }
  };

  // Void Invoice Modal
  window.openVoidInvoiceModal = async function (invoiceId) {
    const modal = document.getElementById('voidInvoiceModal');
    const alertBox = document.getElementById('voidModalAlert');
    const submitBtn = document.getElementById('btnSubmitVoid');
    const hiddenId = document.getElementById('voidModalInvoiceIdInput');
    const refundSection = document.getElementById('voidRefundSection');
    const refundCheck = document.getElementById('voidAllowRefundCheck');

    if (hiddenId) hiddenId.value = invoiceId;
    if (alertBox) alertBox.classList.add('hidden');
    if (refundSection) refundSection.classList.add('hidden');
    if (refundCheck) refundCheck.checked = false;
    if (submitBtn) submitBtn.disabled = false;

    document.getElementById('voidModalInvoiceId').textContent = invoiceId;
    document.getElementById('voidReasonInput').value = '';
    document.getElementById('voidConfirmCheck').checked = false;

    if (modal) modal.classList.remove('hidden');
    syncBodyModalLock();

    try {
      const res = await fetch(`/api/financial/invoices/${encodeURIComponent(invoiceId)}`);
      const result = await res.json();
      if (!result.success || !result.data) {
        throw new Error(result.message || 'تعذر تحميل بيانات الفاتورة');
      }

      const inv = result.data;
      const total = Number(inv.totalAmount || 0);
      const paid = Number(inv.paidAmount || 0);
      const remaining = Math.max(0, Math.round((total - paid) * 100) / 100);

      document.getElementById('voidModalInvoiceId').textContent = inv.invoiceNumber || inv.id;
      document.getElementById('voidModalCustName').textContent = inv.customerName ? `${inv.customerName} (${inv.customerId})` : (inv.customerId || '--');
      document.getElementById('voidModalTotal').textContent = `${total.toFixed(2)} EGP`;
      document.getElementById('voidModalPaidAmount').textContent = `${paid.toFixed(2)} EGP`;
      document.getElementById('voidModalRemaining').textContent = `${remaining.toFixed(2)} EGP`;

      const statusBadge = document.getElementById('voidModalStatusBadge');
      if (statusBadge) {
        if (inv.status === 'voided') {
          statusBadge.textContent = 'ملغاة بالفعل';
          statusBadge.className = 'badge badge-void';
          if (alertBox) {
            alertBox.textContent = '⚠️ هذه الفاتورة تم إلغاؤها وعكسها محاسبياً مسبقاً.';
            alertBox.classList.remove('hidden');
          }
          if (submitBtn) submitBtn.disabled = true;
          return;
        } else {
          statusBadge.textContent = inv.status;
          statusBadge.className = 'badge badge-paid';
        }
      }

      if (paid > 0 && refundSection) {
        refundSection.classList.remove('hidden');
      }
    } catch (err) {
      console.error('Error fetching invoice for void:', err);
      if (alertBox) {
        alertBox.textContent = `❌ ${err.message}`;
        alertBox.classList.remove('hidden');
      }
    }
  };

  window.closeVoidInvoiceModal = function () {
    const modal = document.getElementById('voidInvoiceModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
  };

  window.submitVoidInvoice = async function (event) {
    event.preventDefault();
    const hiddenId = document.getElementById('voidModalInvoiceIdInput');
    const invoiceId = hiddenId?.value || document.getElementById('voidModalInvoiceId').textContent;
    const reason = document.getElementById('voidReasonInput').value.trim();
    const operator = document.getElementById('voidOperatorInput').value || 'reception-desk';
    const confirmed = document.getElementById('voidConfirmCheck').checked;
    const allowRefund = document.getElementById('voidAllowRefundCheck')?.checked || false;

    const alertBox = document.getElementById('voidModalAlert');
    const submitBtn = document.getElementById('btnSubmitVoid');
    const submitBtnText = document.getElementById('btnSubmitVoidText');

    if (!confirmed) {
      if (alertBox) {
        alertBox.textContent = 'يرجى تأكيد الرغبة في إلغاء الفاتورة بوضع علامة الصح.';
        alertBox.classList.remove('hidden');
      } else {
        alert('يرجى تأكيد الرغبة في إلغاء الفاتورة');
      }
      return;
    }
    if (!reason) {
      if (alertBox) {
        alertBox.textContent = 'يرجى توضيح سبب الإلغاء بدقة.';
        alertBox.classList.remove('hidden');
      } else {
        alert('يرجى توضيح سبب الإلغاء بدقة');
      }
      return;
    }

    try {
      if (submitBtn) submitBtn.disabled = true;
      if (submitBtnText) submitBtnText.textContent = '⏳ جاري إلغاء الفاتورة وعكس القيود...';
      if (alertBox) alertBox.classList.add('hidden');

      const res = await fetch(`/api/financial/invoices/${encodeURIComponent(invoiceId)}/void`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason, operator, allowRefund })
      });
      const result = await res.json();
      if (result.success) {
        alert(`✅ ${result.message || 'تم إلغاء الفاتورة وعكس قيودها بنجاح'}`);
        closeVoidInvoiceModal();
        loadFinancialLedger();
        if (typeof loadedHistoryCustId !== 'undefined' && loadedHistoryCustId) {
          viewCustomerHistory(loadedHistoryCustId);
        }
      } else {
        const errorMsg = result.message || result.error || 'تعذر إلغاء الفاتورة';
        if (alertBox) {
          alertBox.textContent = `❌ ${errorMsg}`;
          alertBox.classList.remove('hidden');
        } else {
          alert(`❌ ${errorMsg}`);
        }
      }
    } catch (err) {
      if (alertBox) {
        alertBox.textContent = `❌ خطأ في الاتصال: ${err.message}`;
        alertBox.classList.remove('hidden');
      } else {
        alert(`❌ خطأ في الاتصال: ${err.message}`);
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
      if (submitBtnText) submitBtnText.textContent = '🚫 تأكيد إلغاء الفاتورة';
    }
  };

  // 5. System Audit Trail Logic
  window.loadAuditLogs = async function () {
    const isSwitching = window.ScrollManager && window.ScrollManager.isTabSwitching;
    const currentScrollY = isSwitching ? 0 : (window.scrollY || document.documentElement.scrollTop || 0);
    const category = document.getElementById('auditCategorySelect')?.value || 'all';
    const outcome = document.getElementById('auditOutcomeSelect')?.value || 'all';

    try {
      const res = await fetch(`/api/audit-logs?category=${category}&outcome=${outcome}&limit=100`);
      const result = await res.json();
      const tbody = document.getElementById('auditTableBody');
      if (tbody && result.success) {
        const logs = result.data || [];
        if (logs.length === 0) {
          tbody.innerHTML = '<tr><td colspan="8" class="loading-cell">لا توجد سجلات تدقيق مطابقة</td></tr>';
        } else {
          tbody.innerHTML = logs.map(l => `
            <tr>
              <td>${formatUiDateTime(l.timestamp)}</td>
              <td><span class="badge">${l.category}</span></td>
              <td><strong>${l.action}</strong></td>
              <td><code>${l.operator || 'local-system'}</code></td>
              <td>${l.entityType}: <code>${l.entityId || '--'}</code></td>
              <td>
                <span class="badge ${l.outcome === 'success' ? 'badge-paid' : (l.outcome === 'warning' ? 'badge-partial' : 'badge-unpaid')}">
                  ${l.outcome}
                </span>
              </td>
              <td>${l.description}</td>
              <td><button type="button" class="btn-sm" onclick="alert(decodeURIComponent('${encodeURIComponent(l.metadataJson || '{}')}'))">عرض JSON</button></td>
            </tr>
          `).join('');
        }
      }
      if (!isSwitching && currentScrollY > 0) {
        window.scrollTo({ top: currentScrollY, behavior: 'instant' });
        requestAnimationFrame(() => window.scrollTo({ top: currentScrollY, behavior: 'instant' }));
      }
    } catch (err) {
      console.error('Failed to load audit logs:', err);
    }
  };

  // 6. Technical Diagnostics Logic
  window.loadDiagnostics = async function () {
    try {
      const res = await fetch('/api/system-logs?limit=50');
      const result = await res.json();
      const tbody = document.getElementById('diagnosticsErrorsTableBody');
      if (tbody && result.success) {
        const errors = result.data || [];
        if (errors.length === 0) {
          tbody.innerHTML = '<tr><td colspan="7" class="loading-cell">سجل الأخطاء نظيف تماماً ولا توجد أخطاء مسجلة</td></tr>';
        } else {
          tbody.innerHTML = errors.map(e => `
            <tr>
              <td>${formatUiDateTime(e.timestamp)}</td>
              <td><strong>${e.component}</strong></td>
              <td><span class="badge ${e.severity === 'error' ? 'badge-unpaid' : 'badge-partial'}">${e.severity}</span></td>
              <td>${e.errorCategory || '--'}</td>
              <td>${e.errorMessage}</td>
              <td>${e.entityRef ? `<code>${e.entityRef}</code>` : '--'}</td>
              <td>${e.recovered ? '✅ نعم' : '❌ لا'}</td>
            </tr>
          `).join('');
        }
      }
    } catch (err) {
      console.error('Failed to load system diagnostics:', err);
    }
  };

  window.runHealthCheck = async function () {
    // 1. POS Backend uptime
    const uptimeEl = document.getElementById('healthBackendUptime');
    if (uptimeEl) uptimeEl.textContent = `Active at ${new Date().toLocaleTimeString()}`;

    // 2. WhatsApp Ping
    const waStatus = document.getElementById('healthWhatsappStatus');
    const waSub = document.getElementById('healthWhatsappSub');
    if (waStatus) waStatus.textContent = 'جارِ الفحص...';

    try {
      const waRes = await fetch('/api/whatsapp/status').catch(() => null);
      if (waRes && waRes.ok) {
        const data = await waRes.json();
        if (data.status === 'connected' || data.status === 'authenticated' || data.authenticated === true || data.status === 'ready') {
          if (waStatus) waStatus.textContent = '🟢 Online :4000';
          if (waSub) waSub.textContent = 'متصل وجاهز للإرسال';
        } else {
          if (waStatus) waStatus.textContent = '🟡 Offline :4000';
          if (waSub) waSub.textContent = data.message || 'خدمة الواتساب غير مشغلة';
        }
      } else {
        if (waStatus) waStatus.textContent = '🟡 Offline :4000';
        if (waSub) waSub.textContent = 'خدمة الواتساب غير مشغلة';
      }
    } catch (e) {
      if (waStatus) waStatus.textContent = '🟡 Offline :4000';
    }
  };

  window.runSqliteIntegrityCheck = async function () {
    try {
      const res = await fetch('/api/admin/integrity-check');
      const result = await res.json();
      if (result.success && result.integrity === 'ok') {
        alert('🛡️ فحص سلامة قاعدة البيانات: سليمة 100% (PRAGMA integrity_check = ok)');
      } else {
        alert(`⚠️ نتيجة الفحص: ${JSON.stringify(result)}`);
      }
    } catch (err) {
      alert(`❌ فشل الاتصال: ${err.message}`);
    }
  };

  // 7. Safe Test Data Tools & Management Logic
  function showToolsFeedback(type, text) {
    const banner = document.getElementById('toolsFeedbackBanner');
    if (!banner) return;
    banner.className = `feedback-banner ${type}`;
    banner.innerHTML = (type === 'success' ? '✅ ' : '❌ ') + text;
    banner.classList.remove('hidden');
    setTimeout(() => {
      banner.classList.add('hidden');
    }, 7000);
  }

  async function generateIsolatedTestData() {
    const custCountInput = document.getElementById('testCustCount');
    const sessionsInput = document.getElementById('testSessionsPerCust');
    const custCount = Math.max(1, Math.min(20, Number(custCountInput?.value) || 3));
    const sessionsPerCust = Math.max(1, Math.min(10, Number(sessionsInput?.value) || 2));

    const btn = document.getElementById('btnGenerateTestData');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '⏳ جارِ إنشاء البيانات التجريبية...';
    }

    try {
      const res = await fetch('/api/admin/test-data/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ custCount, sessionsPerCust, operator: 'admin' })
      });
      const result = await res.json();
      if (result.success) {
        const info = result.created || {};
        const successMsg = `تم توليد البيانات بنجاح: ${info.customers || custCount} عملاء تجريبيين، ${info.sessions || (custCount * sessionsPerCust)} جلسات، و ${info.invoices || (custCount * sessionsPerCust)} فواتير تجريبية.`;
        showToolsFeedback('success', successMsg);
        loadCustomerRoster();
        await previewTestDataCounts();
      } else {
        showToolsFeedback('error', `فشل التوليد: ${result.message || result.error || 'خطأ غير معروف'}`);
      }
    } catch (err) {
      showToolsFeedback('error', `خطأ في الاتصال بالسيرفر: ${err.message}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
    }
  }

  async function previewTestDataCounts() {
    const btn = document.getElementById('btnPreviewTestData');
    if (btn) btn.classList.add('loading');

    try {
      const res = await fetch('/api/admin/test-data/preview');
      const result = await res.json();
      if (result.success && result.data) {
        const d = result.data;
        const custEl = document.getElementById('prevTestCusts');
        const sessEl = document.getElementById('prevTestSessions');
        const invEl = document.getElementById('prevTestInvoices');
        const ledEl = document.getElementById('prevTestLedger');

        if (custEl) custEl.textContent = d.customers || d.testCustomers || 0;
        if (sessEl) sessEl.textContent = d.sessions || d.testSessions || 0;
        if (invEl) invEl.textContent = d.invoices || d.testInvoices || 0;
        if (ledEl) ledEl.textContent = d.ledgerEntries || d.testTransactions || 0;
      }
    } catch (err) {
      console.error('Failed to preview test data counts:', err);
    } finally {
      if (btn) btn.classList.remove('loading');
    }
  }

  async function openCleanupConfirmModal() {
    await previewTestDataCounts();
    const custCount = document.getElementById('prevTestCusts')?.textContent || '0';
    const sessionCount = document.getElementById('prevTestSessions')?.textContent || '0';
    const invoiceCount = document.getElementById('prevTestInvoices')?.textContent || '0';
    const ledgerCount = document.getElementById('prevTestLedger')?.textContent || '0';

    const cleanCustEl = document.getElementById('cleanModalCustCount');
    const cleanSessEl = document.getElementById('cleanModalSessionCount');
    const cleanInvEl = document.getElementById('cleanModalInvoiceCount');
    const cleanLedEl = document.getElementById('cleanModalLedgerCount');

    if (cleanCustEl) cleanCustEl.textContent = custCount;
    if (cleanSessEl) cleanSessEl.textContent = sessionCount;
    if (cleanInvEl) cleanInvEl.textContent = invoiceCount;
    if (cleanLedEl) cleanLedEl.textContent = ledgerCount;

    const modal = document.getElementById('cleanupTestModal');
    if (modal) {
      modal.classList.remove('hidden');
      syncBodyModalLock();
    }
  }

  function closeCleanupTestModal() {
    const modal = document.getElementById('cleanupTestModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
  }

  async function executeSafeTestCleanup() {
    const btn = document.getElementById('btnConfirmCleanup');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '⏳ جارِ الحذف الآمن...';
    }

    try {
      const res = await fetch('/api/admin/test-data/cleanup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true, operator: 'admin' })
      });
      const result = await res.json();
      if (result.success) {
        closeCleanupTestModal();
        const successMsg = `تم تنظيف وحذف كافة السجلات التجريبية بأمان تام! تم أخذ نسخة احتياطية أولاً: ${result.backupFile || 'مكتملة'}`;
        showToolsFeedback('success', successMsg);
        loadCustomerRoster();
        await previewTestDataCounts();
      } else {
        showToolsFeedback('error', `فشل التنظيف: ${result.message || result.error || 'خطأ غير معروف'}`);
      }
    } catch (err) {
      showToolsFeedback('error', `خطأ في الاتصال: ${err.message}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
    }
  }

  async function archiveCustomerById() {
    const input = document.getElementById('archiveCustIdInput');
    const custId = input ? input.value.trim() : '';
    if (!custId) {
      alert('يرجى إدخال كود العميل أولاً (مثال: CUST-0005)');
      return;
    }

    if (!confirm(`هل أنت متأكد من رغبتك في أرشفة العميل ${custId}؟\nلن يتم حذف أي من زياراته السابقة أو فواتيره من السجلات التاريخية والمالية.`)) {
      return;
    }

    try {
      const res = await fetch('/api/admin/customers/archive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: custId, operator: 'admin' })
      });
      const result = await res.json();
      if (result.success) {
        showToolsFeedback('success', `تم أرشفة العميل ${custId} بنجاح مع الاحتفاظ بكافة سجلاته السابقة.`);
        if (input) input.value = '';
        loadCustomerRoster();
      } else {
        showToolsFeedback('error', `فشل الأرشفة: ${result.message || result.error || 'تعذر أرشفة العميل'}`);
      }
    } catch (err) {
      showToolsFeedback('error', `خطأ: ${err.message}`);
    }
  }

  async function triggerInstantBackup() {
    const feedback = document.getElementById('backupFeedback');
    try {
      const res = await fetch('/api/admin/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: 'admin' })
      });
      const result = await res.json();
      if (result.success) {
        const msg = `تم إنشاء نسخة احتياطية فورية بنجاح في:\n${result.dbBackup}`;
        showToolsFeedback('success', msg);
        if (feedback) {
          feedback.textContent = msg;
          feedback.classList.remove('hidden');
        }
      } else {
        showToolsFeedback('error', `فشل النسخ: ${result.message || result.error}`);
      }
    } catch (err) {
      showToolsFeedback('error', `خطأ: ${err.message}`);
    }
  }

  // Bind to window for inline HTML onclick handlers
  window.showToolsFeedback = showToolsFeedback;
  window.generateIsolatedTestData = generateIsolatedTestData;
  window.previewTestDataCounts = previewTestDataCounts;
  window.openCleanupConfirmModal = openCleanupConfirmModal;
  window.closeCleanupTestModal = closeCleanupTestModal;
  window.executeSafeTestCleanup = executeSafeTestCleanup;
  window.archiveCustomerById = archiveCustomerById;
  window.triggerInstantBackup = triggerInstantBackup;

  // ====================================================
  // Dynamic Progressive Hourly Pricing Engine UI Logic
  // ====================================================

  window.currentActivePricingVersion = null;
  let cachedPricingSchedules = [];
  let cachedPricingActivations = [];

  async function fetchActivePricingVersion() {
    try {
      const res = await fetch('/api/pricing/active');
      const json = await res.json();
      if (json.success && json.data) {
        window.currentActivePricingVersion = json.data;
      }
    } catch (e) {
      console.warn('Could not fetch active pricing version:', e);
    }
  }

  async function fetchGlobalHourlyRate() {
    try {
      const res = await fetch('/api/settings/global-rate');
      const json = await res.json();
      if (json.success && json.globalHourlyRate) {
        globalHourlyRate = Number(json.globalHourlyRate);
        localStorage.setItem('mixpoint_hourly_rate', globalHourlyRate);
        const rateInput = document.getElementById('globalDefaultRate');
        if (rateInput) rateInput.value = globalHourlyRate;
      }
    } catch (e) {
      console.warn('Could not fetch global hourly rate:', e);
    }
  }

  window.fetchGlobalHourlyRate = fetchGlobalHourlyRate;
  window.fetchActivePricingVersion = fetchActivePricingVersion;

  function showPricingFeedback(type, message) {
    const banner = document.getElementById('pricingFeedbackBanner');
    if (!banner) return;
    banner.className = `feedback-banner ${type === 'success' ? 'feedback-success' : 'feedback-error'}`;
    banner.innerHTML = `<span class="feedback-icon">${type === 'success' ? '✅' : '⚠️'}</span><span>${message}</span>`;
    banner.classList.remove('hidden');
    banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    setTimeout(() => { banner.classList.add('hidden'); }, 8000);
  }

  async function loadPricingModule() {
    const isSwitching = window.ScrollManager && window.ScrollManager.isTabSwitching;
    const currentScrollY = isSwitching ? 0 : (window.scrollY || document.documentElement.scrollTop || 0);
    await fetchActivePricingVersion();
    if (typeof allCustomersList === 'undefined' || !Array.isArray(allCustomersList) || allCustomersList.length === 0) {
      try {
        const res = await fetch('/api/customers');
        const data = await res.json();
        if (Array.isArray(data)) allCustomersList = data;
      } catch (e) { }
    }
    renderActivePricingCard();
    await loadPricingSchedulesList();
    await loadPricingActivationsList();
    if (!isSwitching && currentScrollY > 0) {
      window.scrollTo({ top: currentScrollY, behavior: 'instant' });
      requestAnimationFrame(() => window.scrollTo({ top: currentScrollY, behavior: 'instant' }));
    }
  }

  window.loadPricingModule = loadPricingModule;

  function renderActivePricingCard() {
    const v = window.currentActivePricingVersion;
    if (!v) return;

    const titleEl = document.getElementById('activeScheduleTitle');
    const descEl = document.getElementById('activeScheduleDesc');
    const verBadge = document.getElementById('activeVersionBadge');
    const scopeBadge = document.getElementById('activeScopeBadge');
    const effFromEl = document.getElementById('activeEffectiveFrom');
    const stripEl = document.getElementById('activeTiersStrip');
    const postFinalEl = document.getElementById('activePostFinalSummary');
    const partialEl = document.getElementById('activePartialSummary');
    const sessCountEl = document.getElementById('activeSessionsCount');

    if (titleEl) titleEl.textContent = v.scheduleName || 'الجدول القياسي';
    if (descEl) descEl.textContent = v.scheduleDescription || (v.tiers ? `${v.tiers.length} شرائح ساعية متدرجة` : '');
    if (verBadge) verBadge.textContent = `الإصدار: v${v.versionNumber || 1}`;
    if (scopeBadge) scopeBadge.textContent = v.scope === 'vip' ? 'نطاق: VIP' : 'النطاق: لكافة العملاء';
    if (effFromEl) effFromEl.textContent = v.effectiveFrom ? new Date(v.effectiveFrom).toLocaleDateString('ar-EG', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'منذ الإطلاق';

    let inSpaceCount = 0;
    if (typeof allCustomersList !== 'undefined' && Array.isArray(allCustomersList)) {
      inSpaceCount = allCustomersList.filter(c => c && c.inSpace).length;
    }
    if (sessCountEl) sessCountEl.textContent = inSpaceCount;

    if (stripEl && Array.isArray(v.tiers)) {
      stripEl.innerHTML = v.tiers.map((t, idx) => `
        <div class="tier-strip-item ${t.isFree ? 'tier-strip-free' : ''}">
          <span class="tier-hour-label">ساعة ${t.hour}</span>
          <strong class="tier-price-val">${t.isFree ? 'مجاناً 🎉' : t.price + ' EGP'}</strong>
          ${idx < v.tiers.length - 1 ? '<span class="tier-arrow">←</span>' : ''}
        </div>
      `).join('');

      const postLabel = v.postFinalTierMode === 'fixed_rate'
        ? `سعر ثابت (${v.postFinalTierRate || 25} ج/س)`
        : `تكرار آخر ساعة (${v.tiers[v.tiers.length - 1].price} ج/س)`;
      stripEl.innerHTML += `
        <div class="tier-strip-item tier-strip-post">
          <span class="tier-hour-label">ساعة ${v.tiers[v.tiers.length - 1].hour + 1}+</span>
          <strong class="tier-price-val">${postLabel}</strong>
        </div>
      `;
    }

    if (postFinalEl) {
      postFinalEl.textContent = v.postFinalTierMode === 'fixed_rate'
        ? `سعر ثابت (${v.postFinalTierRate || 25} EGP لجميع الساعات اللاحقة)`
        : `تكرار سعر آخر ساعة (${v.tiers && v.tiers.length > 0 ? v.tiers[v.tiers.length - 1].price : 25} EGP)`;
    }

    if (partialEl) {
      partialEl.textContent = v.partialHourPolicy === 'full_hour'
        ? 'تقريب لأقرب ساعة كاملة'
        : 'حساب نسبي بالدقائق مع حد أدنى ساعة أولى (المعتمد)';
    }
  }

  async function loadPricingSchedulesList() {
    const tbody = document.getElementById('pricingSchedulesTableBody');
    const countBadge = document.getElementById('schedulesCountBadge');
    if (!tbody) return;

    try {
      const res = await fetch('/api/pricing/schedules');
      const json = await res.json();
      if (!json.success || !Array.isArray(json.data)) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: var(--accent-red);">فشل في جلب الجداول</td></tr>';
        return;
      }

      cachedPricingSchedules = json.data;
      if (countBadge) countBadge.textContent = `${json.data.length} جداول`;

      if (json.data.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: var(--text-muted); padding: 20px;">لا توجد جداول تسعير</td></tr>';
        return;
      }

      tbody.innerHTML = json.data.map(s => {
        const isActive = s.status === 'active';
        const isScheduled = s.status === 'scheduled';
        const isArchived = s.status === 'archived';
        const curVer = s.currentVersion;
        const tiersSummary = curVer && curVer.tiers
          ? curVer.tiers.map(t => `${t.price}ج`).join('، ')
          : '--';

        let statusBadgeHtml = '<span class="badge badge-neutral">مسودة</span>';
        if (isActive) statusBadgeHtml = '<span class="badge badge-success">🟢 نشط</span>';
        else if (isScheduled) statusBadgeHtml = '<span class="badge badge-warning">⏰ مجدول</span>';
        else if (isArchived) statusBadgeHtml = '<span class="badge badge-danger">مؤرشف</span>';

        return `
          <tr class="${isActive ? 'row-active-sched' : ''}">
            <td>
              <div style="font-weight: 700; color: #fff;">${s.name}</div>
              ${s.description ? `<div style="font-size: 0.8rem; color: var(--text-muted);">${s.description}</div>` : ''}
            </td>
            <td>${statusBadgeHtml}</td>
            <td>
              <div style="font-weight: 600;">${curVer ? curVer.name : 'v1'}</div>
              <div style="font-size: 0.75rem; color: var(--text-secondary);">${tiersSummary}</div>
            </td>
            <td><span class="badge badge-neutral">${curVer && curVer.tiers ? curVer.tiers.length : 1} شرائح</span></td>
            <td style="font-size: 0.8rem; color: var(--text-secondary);">${formatUiDateTime(s.updatedAt)}</td>
            <td style="text-align: center;">
              <div class="table-actions-btns">
                <button type="button" class="btn btn-xs btn-secondary" title="معاينة الأسعار" onclick="previewScheduleById('${s.id}')">
                  👁️
                </button>
                <button type="button" class="btn btn-xs btn-secondary" title="تعديل الجدول" onclick="openEditScheduleModal('${s.id}')">
                  ✏️
                </button>
                ${!isActive ? `
                <button type="button" class="btn btn-xs btn-primary" title="تفعيل أو جدولة" onclick="openActivationFromScheduleId('${s.id}')">
                  🚀
                </button>
                <button type="button" class="btn btn-xs btn-danger" title="حذف الجدول" onclick="deleteScheduleById('${s.id}')">
                  🗑️
                </button>
                ` : `
                <span class="badge badge-success" style="font-size: 0.75rem;">النشط حالياً</span>
                `}
              </div>
            </td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      console.error('Error loading pricing schedules:', err);
      tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--accent-red);">خطأ: ${err.message}</td></tr>`;
    }
  }

  async function loadPricingActivationsList() {
    const tbody = document.getElementById('pricingActivationsTableBody');
    const badge = document.getElementById('pendingActivationsBadge');
    if (!tbody) return;

    try {
      const res = await fetch('/api/pricing/activations?limit=25');
      const json = await res.json();
      if (!json.success || !Array.isArray(json.data)) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; color: var(--text-muted);">لا توجد سجلات</td></tr>';
        return;
      }

      cachedPricingActivations = json.data;
      const pendingList = json.data.filter(a => a.status === 'pending');
      if (badge) badge.textContent = `${pendingList.length} مجدولة`;

      if (json.data.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; color: var(--text-muted); padding: 20px;">لا توجد تفعيلات مسجلة بعد</td></tr>';
        return;
      }

      tbody.innerHTML = json.data.map(a => {
        const isPending = a.status === 'pending';
        let statusBadge = '<span class="badge badge-neutral">منتهي</span>';
        if (isPending) statusBadge = '<span class="badge badge-warning">⏰ قيد الانتظار</span>';
        else if (a.status === 'active') statusBadge = '<span class="badge badge-success">✅ تم التفعيل</span>';
        else if (a.status === 'cancelled') statusBadge = '<span class="badge badge-danger">🚫 مُلغى</span>';

        const modeText = a.activeSessionsMode === 'reprice_active' ? 'إعادة تسعير النشطة' : 'جلسات جديدة فقط';

        return `
          <tr>
            <td>
              <strong>${a.scheduleName}</strong>
              <div style="font-size: 0.75rem; color: var(--text-muted);">${a.versionName || ''}</div>
            </td>
            <td>${formatUiDateTime(a.scheduledFor)}</td>
            <td><span class="badge badge-neutral" style="font-size: 0.75rem;">${modeText}</span></td>
            <td>${statusBadge}</td>
            <td style="text-align: center;">
              ${isPending ? `
              <button type="button" class="btn btn-xs btn-danger" onclick="cancelPricingActivation('${a.id}')">
                إلغاء الجدولة
              </button>
              ` : `<span style="font-size: 0.8rem; color: var(--text-muted);">—</span>`}
            </td>
          </tr>
        `;
      }).join('');
    } catch (e) {
      console.warn('Could not load activations:', e);
    }
  }

  // --- Tier Editor Functions ---
  let editorTierRows = [];

  window.openNewScheduleModal = function () {
    const modal = document.getElementById('scheduleEditorModal');
    if (!modal) return;
    document.getElementById('editorScheduleId').value = '';
    document.getElementById('editorVersionId').value = '';
    document.getElementById('editorScheduleName').value = '';
    document.getElementById('editorScheduleDesc').value = '';
    document.getElementById('editorModalTitle').textContent = '✨ إنشاء جدول تسعير متدرج جديد';
    document.getElementById('editorModalBadge').textContent = 'مسودة جديدة';
    document.getElementById('editorPostFinalMode').value = 'repeat_last';
    document.getElementById('editorPostFinalRateGroup').style.display = 'none';
    document.getElementById('editorPartialPolicy').value = 'prorated';
    document.getElementById('editorMinChargePolicy').value = 'none';

    editorTierRows = [
      { hour: 1, price: 40, isFree: false },
      { hour: 2, price: 35, isFree: false },
      { hour: 3, price: 30, isFree: false },
      { hour: 4, price: 25, isFree: false }
    ];
    renderEditorTiersTable();
    modal.classList.remove('hidden');
  };

  window.openEditScheduleModal = async function (scheduleId) {
    const sched = cachedPricingSchedules.find(s => s.id === scheduleId);
    if (!sched) return;

    const modal = document.getElementById('scheduleEditorModal');
    if (!modal) return;

    document.getElementById('editorScheduleId').value = sched.id;
    document.getElementById('editorVersionId').value = sched.currentVersionId || '';
    document.getElementById('editorScheduleName').value = sched.name;
    document.getElementById('editorScheduleDesc').value = sched.description || '';
    document.getElementById('editorModalTitle').textContent = `✏️ تعديل جدول: ${sched.name}`;
    document.getElementById('editorModalBadge').textContent = sched.status === 'active' ? 'نشط (سينتج إصدار جديد)' : 'تعديل مسودة';

    const curVer = sched.currentVersion;
    if (curVer) {
      document.getElementById('editorPostFinalMode').value = curVer.postFinalTierMode || 'repeat_last';
      document.getElementById('editorPostFinalRate').value = curVer.postFinalTierRate || 25;
      document.getElementById('editorPartialPolicy').value = curVer.partialHourPolicy || 'prorated';
      document.getElementById('editorMinChargePolicy').value = curVer.minChargePolicy || 'first_hour';
      togglePostFinalRateInput();

      editorTierRows = curVer.tiers && curVer.tiers.length > 0
        ? curVer.tiers.map(t => ({ hour: t.hour, price: t.price, isFree: t.isFree }))
        : [{ hour: 1, price: 25, isFree: false }];
    } else {
      editorTierRows = [{ hour: 1, price: 25, isFree: false }];
    }

    renderEditorTiersTable();
    modal.classList.remove('hidden');
    syncBodyModalLock();
  };

  window.closeScheduleEditorModal = function () {
    const modal = document.getElementById('scheduleEditorModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
  };

  function renderEditorTiersTable() {
    const tbody = document.getElementById('editorTiersTableBody');
    if (!tbody) return;

    tbody.innerHTML = editorTierRows.map((t, idx) => `
      <tr data-index="${idx}">
        <td style="text-align: center; font-weight: 700;">ساعة ${t.hour}</td>
        <td>
          <input type="number" min="0" step="any" class="time-input-field tier-price-input"
            value="${t.price}" ${t.isFree ? 'disabled' : ''}
            style="font-weight: 700; width: 140px; text-align: center;"
            oninput="handleEditorTierPriceChange(${idx}, this.value)" />
          <span style="margin-right: 6px; font-weight: 600; font-size: 0.85rem;">EGP</span>
        </td>
        <td style="text-align: center;">
          <input type="checkbox" class="tier-free-checkbox" ${t.isFree ? 'checked' : ''}
            onchange="handleEditorTierFreeChange(${idx}, this.checked)" />
          <label style="margin-right: 4px; font-size: 0.85rem; font-weight: 600;">ساعة مجانية</label>
        </td>
        <td style="text-align: center;">
          ${editorTierRows.length > 1 ? `
          <button type="button" class="btn btn-xs btn-danger" onclick="removeEditorTierRow(${idx})">
            ✖
          </button>
          ` : `
          <span style="color: var(--text-muted); font-size: 0.75rem;">إلزامية</span>
          `}
        </td>
      </tr>
    `).join('');
  }

  window.handleEditorTierPriceChange = function (index, val) {
    if (editorTierRows[index]) {
      const p = Math.max(0, Number(val) || 0);
      editorTierRows[index].price = p;
      editorTierRows[index].isFree = p === 0;
    }
  };

  window.handleEditorTierFreeChange = function (index, checked) {
    if (editorTierRows[index]) {
      editorTierRows[index].isFree = checked;
      if (checked) {
        editorTierRows[index].price = 0;
      } else if (editorTierRows[index].price === 0) {
        editorTierRows[index].price = 25;
      }
      renderEditorTiersTable();
    }
  };

  window.addEditorTierRow = function () {
    const nextHour = editorTierRows.length + 1;
    const lastTierPrice = editorTierRows.length > 0 ? editorTierRows[editorTierRows.length - 1].price : 25;
    editorTierRows.push({
      hour: nextHour,
      price: lastTierPrice > 0 ? lastTierPrice : 25,
      isFree: false
    });
    renderEditorTiersTable();
  };

  window.removeEditorTierRow = function (index) {
    if (editorTierRows.length <= 1) return;
    editorTierRows.splice(index, 1);
    editorTierRows.forEach((t, i) => { t.hour = i + 1; });
    renderEditorTiersTable();
  };

  window.togglePostFinalRateInput = function () {
    const mode = document.getElementById('editorPostFinalMode').value;
    const group = document.getElementById('editorPostFinalRateGroup');
    if (group) {
      group.style.display = mode === 'fixed_rate' ? 'block' : 'none';
    }
  };

  window.applyEditorPreset = function (presetKey) {
    if (presetKey === 'standard_25') {
      editorTierRows = [{ hour: 1, price: 25, isFree: false }];
    } else if (presetKey === 'progressive_free56') {
      editorTierRows = [
        { hour: 1, price: 40, isFree: false },
        { hour: 2, price: 35, isFree: false },
        { hour: 3, price: 30, isFree: false },
        { hour: 4, price: 25, isFree: false },
        { hour: 5, price: 0, isFree: true },
        { hour: 6, price: 0, isFree: true }
      ];
    } else if (presetKey === 'descending') {
      editorTierRows = [
        { hour: 1, price: 35, isFree: false },
        { hour: 2, price: 30, isFree: false },
        { hour: 3, price: 25, isFree: false },
        { hour: 4, price: 20, isFree: false }
      ];
    }
    renderEditorTiersTable();
  };

  function collectEditorData() {
    const name = document.getElementById('editorScheduleName').value.trim();
    if (!name) {
      alert('يرجى إدخال اسم جدول التسعير');
      return null;
    }
    if (editorTierRows.length === 0) {
      alert('يجب تحديد شريحة ساعية واحدة على الأقل');
      return null;
    }

    const description = document.getElementById('editorScheduleDesc').value.trim();
    const postFinalTierMode = document.getElementById('editorPostFinalMode').value;
    const postFinalTierRate = Number(document.getElementById('editorPostFinalRate').value) || 25;
    const partialHourPolicy = document.getElementById('editorPartialPolicy').value;
    const minChargePolicy = document.getElementById('editorMinChargePolicy').value;

    return {
      name,
      description,
      tiers: editorTierRows,
      postFinalTierMode,
      postFinalTierRate,
      partialHourPolicy,
      minChargePolicy
    };
  }

  window.saveScheduleFromEditor = async function () {
    const data = collectEditorData();
    if (!data) return;

    const schedId = document.getElementById('editorScheduleId').value;
    try {
      let res;
      if (schedId) {
        res = await fetch(`/api/pricing/schedules/${schedId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
      } else {
        res = await fetch('/api/pricing/schedules', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
      }
      const json = await res.json();
      if (json.success) {
        showPricingFeedback('success', json.message);
        closeScheduleEditorModal();
        await loadPricingModule();
      } else {
        alert(json.message || 'فشل في حفظ جدول التسعير');
      }
    } catch (err) {
      alert('حدث خطأ أثناء الحفظ: ' + err.message);
    }
  };

  window.openActivationFromEditor = async function () {
    const data = collectEditorData();
    if (!data) return;

    const schedId = document.getElementById('editorScheduleId').value;
    let savedSchedule = null;
    try {
      let res;
      if (schedId) {
        res = await fetch(`/api/pricing/schedules/${schedId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
      } else {
        res = await fetch('/api/pricing/schedules', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
      }
      const json = await res.json();
      if (!json.success) {
        alert('فشل في حفظ التعديلات قبل التفعيل: ' + json.message);
        return;
      }
      savedSchedule = json.data;
    } catch (e) {
      alert('خطأ أثناء حفظ التعديلات: ' + e.message);
      return;
    }

    closeScheduleEditorModal();
    const verId = savedSchedule.currentVersionId || (savedSchedule.currentVersion ? savedSchedule.currentVersion.id : null);
    openActivationModal(verId, savedSchedule.id, savedSchedule.name, savedSchedule.currentVersion ? savedSchedule.currentVersion.name : 'v1', data.tiers);
  };

  window.openActivationFromScheduleId = function (scheduleId) {
    const sched = cachedPricingSchedules.find(s => s.id === scheduleId);
    if (!sched) return;
    const ver = sched.currentVersion;
    openActivationModal(
      sched.currentVersionId || (ver ? ver.id : null),
      sched.id,
      sched.name,
      ver ? ver.name : 'v1',
      ver ? ver.tiers : []
    );
  };

  window.openActivationModal = function (versionId, scheduleId, schedName, verName, tiers) {
    const modal = document.getElementById('activatePricingModal');
    if (!modal) return;

    document.getElementById('activateTargetVersionId').value = versionId;
    document.getElementById('activateTargetScheduleId').value = scheduleId;
    document.getElementById('actSummaryName').textContent = schedName;
    document.getElementById('actSummaryVersion').textContent = verName;

    const tiersStr = Array.isArray(tiers) && tiers.length > 0
      ? tiers.map(t => `س${t.hour}: ${t.isFree ? 'مجاناً' : t.price + 'ج'}`).join(' ← ')
      : '--';
    document.getElementById('actSummaryTiers').textContent = tiersStr;

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(0, 0, 0, 0);
    const localIso = new Date(tomorrow.getTime() - (tomorrow.getTimezoneOffset() * 60000)).toISOString().slice(0, 16);
    document.getElementById('scheduledDateTimeInput').value = localIso;

    const immRadio = modal.querySelector('input[name="activationTiming"][value="immediate"]');
    if (immRadio) immRadio.checked = true;
    toggleScheduleDateTimeInput();

    modal.classList.remove('hidden');
    syncBodyModalLock();
  };

  window.closeActivatePricingModal = function () {
    const modal = document.getElementById('activatePricingModal');
    if (modal) modal.classList.add('hidden');
    syncBodyModalLock();
  };

  window.toggleScheduleDateTimeInput = function () {
    const modal = document.getElementById('activatePricingModal');
    if (!modal) return;
    const selected = modal.querySelector('input[name="activationTiming"]:checked')?.value;
    const group = document.getElementById('scheduledDateTimeGroup');
    if (group) {
      group.style.display = selected === 'scheduled' ? 'block' : 'none';
    }
  };

  window.submitPricingActivation = async function () {
    const modal = document.getElementById('activatePricingModal');
    if (!modal) return;

    const versionId = document.getElementById('activateTargetVersionId').value;
    const scheduleId = document.getElementById('activateTargetScheduleId').value;
    const activeSessionsMode = modal.querySelector('input[name="activeSessionsMode"]:checked')?.value || 'new_only';
    const timing = modal.querySelector('input[name="activationTiming"]:checked')?.value || 'immediate';
    const notes = document.getElementById('activationNotes').value.trim();

    try {
      if (timing === 'immediate') {
        const res = await fetch('/api/pricing/activate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            versionId,
            activeSessionsMode,
            operator: 'admin',
            notes
          })
        });
        const json = await res.json();
        if (json.success) {
          showPricingFeedback('success', json.message);
          closeActivatePricingModal();
          await loadPricingModule();
        } else {
          alert(json.message || 'فشل التفعيل');
        }
      } else {
        const dtStr = document.getElementById('scheduledDateTimeInput').value;
        if (!dtStr) {
          alert('يرجى تحديد موعد التفعيل المستقبلي');
          return;
        }
        const scheduledDate = new Date(dtStr);
        if (isNaN(scheduledDate.getTime()) || scheduledDate.getTime() <= Date.now()) {
          alert('يرجى اختيار تاريخ ووقت مستقبلي صالح');
          return;
        }

        const res = await fetch('/api/pricing/schedule-activation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scheduleId,
            versionId,
            scheduledFor: scheduledDate.toISOString(),
            activeSessionsMode,
            operator: 'admin',
            notes
          })
        });
        const json = await res.json();
        if (json.success) {
          showPricingFeedback('success', json.message);
          closeActivatePricingModal();
          await loadPricingModule();
        } else {
          alert(json.message || 'فشل في جدولة التفعيل');
        }
      }
    } catch (e) {
      alert('خطأ أثناء التفعيل: ' + e.message);
    }
  };

  window.cancelPricingActivation = async function (activationId) {
    if (!confirm('هل أنت متأكد من رغبتك في إلغاء هذه الجدولة؟')) return;
    try {
      const res = await fetch('/api/pricing/cancel-activation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activationId, operator: 'admin' })
      });
      const json = await res.json();
      if (json.success) {
        showPricingFeedback('success', 'تم إلغاء الجدولة بنجاح');
        await loadPricingModule();
      } else {
        alert(json.message || 'فشل في إلغاء الجدولة');
      }
    } catch (e) {
      alert('خطأ: ' + e.message);
    }
  };

  window.deleteScheduleById = async function (scheduleId) {
    const sched = cachedPricingSchedules.find(s => s.id === scheduleId);
    const name = sched ? sched.name : scheduleId;
    if (!confirm(`هل أنت متأكد من حذف جدول التسعير "${name}"؟`)) return;

    try {
      const res = await fetch(`/api/pricing/schedules/${scheduleId}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: 'admin' })
      });
      const json = await res.json();
      if (json.success) {
        showPricingFeedback('success', json.message);
        await loadPricingModule();
      } else {
        alert(json.message || 'فشل في الحذف');
      }
    } catch (e) {
      alert('خطأ: ' + e.message);
    }
  };

  // --- Live Preview Modal Functions ---
  let activePreviewVersion = null;

  window.previewSchedule = async function (tiers, policies = {}, scheduleTitle = 'معاينة الأسعار') {
    const modal = document.getElementById('pricingPreviewModal');
    if (!modal) return;

    document.getElementById('previewModalTitle').textContent = `👁️ ${scheduleTitle}`;

    try {
      const res = await fetch('/api/pricing/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tiers,
          postFinalTierMode: policies.postFinalTierMode || 'repeat_last',
          postFinalTierRate: policies.postFinalTierRate || 25,
          partialHourPolicy: policies.partialHourPolicy || 'prorated',
          minChargePolicy: policies.minChargePolicy || 'first_hour'
        })
      });
      const json = await res.json();
      if (!json.success || !json.data) {
        alert('فشل في حساب المعاينة');
        return;
      }

      activePreviewVersion = json.data.version;
      const tbody = document.getElementById('previewCheckpointsTableBody');
      if (tbody) {
        tbody.innerHTML = json.data.previews.map(p => {
          const breakdownSummary = p.breakdown.map(b => `س${b.hour}: ${b.isFree ? '0ج (مجاناً)' : b.cost + 'ج'}`).join(' + ');
          return `
            <tr>
              <td><strong>${p.durationText}</strong></td>
              <td><strong class="text-emerald" style="font-size: 1.1rem;">${p.timeCost.toFixed(2)} EGP</strong></td>
              <td style="font-size: 0.85rem; color: var(--text-secondary);">${breakdownSummary}</td>
              <td style="text-align: center;">${p.minChargeApplied ? '<span class="badge badge-warning">تطبيق حد أدنى</span>' : '—'}</td>
            </tr>
          `;
        }).join('');
      }

      runSimulatedDurationCalc();
      modal.classList.remove('hidden');
    } catch (e) {
      alert('خطأ أثناء المعاينة: ' + e.message);
    }
  };

  window.previewScheduleById = function (scheduleId) {
    const sched = cachedPricingSchedules.find(s => s.id === scheduleId);
    if (!sched || !sched.currentVersion) return;
    const v = sched.currentVersion;
    previewSchedule(v.tiers, v, `معاينة: ${sched.name}`);
  };

  window.previewActiveSchedule = function () {
    const v = window.currentActivePricingVersion;
    if (!v) return;
    previewSchedule(v.tiers, v, `معاينة التسعير النشط: ${v.scheduleName}`);
  };

  window.previewCurrentEditorSchedule = function () {
    const data = collectEditorData();
    if (!data) return;
    previewSchedule(data.tiers, data, `معاينة: ${data.name}`);
  };

  window.closePricingPreviewModal = function () {
    const modal = document.getElementById('pricingPreviewModal');
    if (modal) modal.classList.add('hidden');
  };

  window.runSimulatedDurationCalc = function () {
    const h = parseInt(document.getElementById('simHoursInput')?.value, 10) || 0;
    const m = parseInt(document.getElementById('simMinsInput')?.value, 10) || 0;
    const totalMins = (h * 60) + m;

    const costEl = document.getElementById('simResultCost');
    const bkdEl = document.getElementById('simResultBreakdown');
    if (!costEl || !activePreviewVersion) return;

    if (totalMins <= 0) {
      costEl.textContent = '0.00 EGP';
      if (bkdEl) bkdEl.textContent = '--';
      return;
    }

    const cost = calculateClientProgressiveCost(totalMins, activePreviewVersion);
    costEl.textContent = `${cost.toFixed(2)} EGP`;

    const hours = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    let desc = `${hours > 0 ? hours + ' ساعة ' : ''}${mins > 0 ? mins + ' دقيقة' : ''}`;
    if (bkdEl) bkdEl.textContent = `(المدة: ${desc.trim()})`;
  };

  window.editActiveSchedule = function () {
    const v = window.currentActivePricingVersion;
    if (v && v.scheduleId) {
      openEditScheduleModal(v.scheduleId);
    }
  };

  // Initial calls
  const globalRateInput = document.getElementById('globalDefaultRate');
  if (globalRateInput) {
    globalRateInput.value = globalHourlyRate;
  }
  ScrollManager.init();
  checkServerHealth();
  ensureInputFocus();
  fetchGlobalHourlyRate();
  fetchActivePricingVersion();
  loadCustomerRoster();
  initSSE();

  // If URL has a specific tab hash upon initial loading, activate that tab
  if (window.location.hash && window.location.hash !== '#pos') {
    const hashTab = window.location.hash.replace('#', '');
    if (typeof switchMainTab === 'function') {
      switchMainTab(hashTab, { skipPushState: true });
    }
  }
});
