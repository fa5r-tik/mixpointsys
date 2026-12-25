/**
 * MIX POINT - Centralized Progressive Hourly Pricing Engine (pricing-engine.js)
 * 
 * Provides pure, deterministic calculations for multi-tiered progressive hourly billing,
 * minimum duration policies, partial-hour pro-rating, and breakdown reporting.
 */

/**
 * Standard duration formatter returning natural, grammatically correct Arabic strings
 * Requirements:
 * - 45 minutes → 45 دقيقة
 * - 1 hour → ساعة واحدة
 * - 1 hour and 30 minutes → ساعة و30 دقيقة
 * - 2 hours → ساعتان
 * - 3 hours and 15 minutes → 3 ساعات و15 دقيقة
 * 
 * @param {number} totalMinutes 
 * @returns {string} Natural Arabic duration string
 */
function formatClearArabicDuration(totalMinutes) {
  const mins = Math.max(1, Math.round(Number(totalMinutes) || 1));
  const hours = Math.floor(mins / 60);
  const remainingMins = mins % 60;

  const getMinsText = (m) => {
    if (m === 1) return 'دقيقة واحدة';
    if (m === 2) return 'دقيقتان';
    if (m >= 3 && m <= 10) return `${m} دقائق`;
    return `${m} دقيقة`;
  };

  const getHoursText = (h) => {
    if (h === 1) return 'ساعة واحدة';
    if (h === 2) return 'ساعتان';
    if (h >= 3 && h <= 10) return `${h} ساعات`;
    return `${h} ساعة`;
  };

  if (hours > 0 && remainingMins > 0) {
    if (hours === 1) {
      return `ساعة و${remainingMins} دقيقة`;
    } else if (hours === 2) {
      return `ساعتان و${remainingMins} دقيقة`;
    } else if (hours >= 3 && hours <= 10) {
      return `${hours} ساعات و${remainingMins} دقيقة`;
    } else {
      return `${hours} ساعة و${remainingMins} دقيقة`;
    }
  } else if (hours > 0) {
    return getHoursText(hours);
  } else {
    return getMinsText(remainingMins);
  }
}

// Alias for backwards compatibility
const formatArabicDuration = formatClearArabicDuration;

/**
 * Returns the Arabic ordinal title for an hour number (1-indexed)
 * e.g., 1 -> 'الساعة الأولى', 5 -> 'الساعة الخامسة'
 * 
 * @param {number|string} hourNumber 
 * @returns {string}
 */
function formatArabicHourOrdinal(hourNumber) {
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
  if (h >= 1 && h < ordinals.length) {
    return ordinals[h];
  }
  return `الساعة ${h}`;
}

/**
 * Calculates the tier cost and completed 20-minute increments for an hourly tier
 * using a deterministic integer remainder allocation policy that preserves
 * the exact configured full-hour price at the 60-minute boundary.
 * 
 * Allocation Policy:
 * base = Math.floor(rate / 3)
 * rem = rate % 3
 * 
 * Three 20-minute intervals:
 * Interval 1 (0–20m):  i1 = base + (rem > 0 ? 1 : 0)
 * Interval 2 (20–40m): i2 = base
 * Interval 3 (40–60m): i3 = base + (rem === 2 ? 1 : 0)
 * 
 * Cumulative charges within tier:
 * - 0–19 minutes: 0 EGP
 * - 20–39 minutes: i1
 * - 40–59 minutes: i1 + i2
 * - 60 minutes: rate (i1 + i2 + i3 === rate)
 * 
 * Target cumulative amounts:
 * - 15 EGP: 20m = 5,  40m = 10, 60m = 15
 * - 20 EGP: 20m = 7,  40m = 13, 60m = 20
 * - 40 EGP: 20m = 14, 40m = 27, 60m = 40
 * - 35 EGP: 20m = 12, 40m = 23, 60m = 35
 * - 30 EGP: 20m = 10, 40m = 20, 60m = 30
 * - 25 EGP: 20m = 9,  40m = 17, 60m = 25
 * -  0 EGP: 20m = 0,  40m = 0,  60m = 0
 * 
 * @param {number} minutesInTier Minutes elapsed in this tier (0 to 60)
 * @param {number} tierHourlyRate Configured price for the full hour
 * @param {string} [partialHourPolicy='prorated'] 'prorated' (20-min increments) or 'full_hour'
 * @returns {{ cost: number, incrementPrice: number, intervals: number[], completedIncrements: number, billableMinutes: number, isFullHour: boolean }}
 */
function calculateTierCost(minutesInTier, tierHourlyRate, partialHourPolicy = 'prorated') {
  const rate = Math.max(0, Math.round(Number(tierHourlyRate) || 0));
  const mins = Math.max(0, Math.min(60, Math.round(Number(minutesInTier) || 0)));

  const base = Math.floor(rate / 3);
  const rem = rate % 3;
  const i1 = rem > 0 ? base + 1 : base;
  const i2 = base;
  const i3 = rem === 2 ? base + 1 : base;

  const cum20 = i1;
  const cum40 = i1 + i2;
  const cum60 = rate;

  if (rate === 0) {
    return {
      cost: 0,
      incrementPrice: 0,
      intervals: [0, 0, 0],
      completedIncrements: mins >= 60 ? 3 : (mins >= 40 ? 2 : (mins >= 20 ? 1 : 0)),
      billableMinutes: mins >= 60 ? 60 : (mins >= 40 ? 40 : (mins >= 20 ? 20 : 0)),
      isFullHour: mins >= 60
    };
  }

  if (mins >= 60 || partialHourPolicy === 'full_hour') {
    return {
      cost: cum60,
      incrementPrice: i1,
      intervals: [i1, i2, i3],
      completedIncrements: 3,
      billableMinutes: 60,
      isFullHour: true
    };
  }

  // 20-minute progressive increment calculation
  let cost = 0;
  let completedIncrements = 0;
  let billableMinutes = 0;

  if (mins >= 40) {
    completedIncrements = 2;
    cost = cum40;
    billableMinutes = 40;
  } else if (mins >= 20) {
    completedIncrements = 1;
    cost = cum20;
    billableMinutes = 20;
  } else {
    completedIncrements = 0;
    cost = 0;
    billableMinutes = 0;
  }

  return {
    cost,
    incrementPrice: i1,
    intervals: [i1, i2, i3],
    completedIncrements,
    billableMinutes,
    isFullHour: false
  };
}

/**
 * Generates the clean display label for a pricing breakdown row
 * Handles: full hours, zero-cost (مجانية), minimum charges, 20-minute increments, and partial hours
 * 
 * @param {object} item Breakdown row from calculateProgressiveStayCost
 * @returns {string}
 */
function formatBreakdownRowDescription(item) {
  const baseOrdinal = formatArabicHourOrdinal(item.hour);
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

/**
 * Formats an accurate, transparent explanation for an hourly tier breakdown row
 * on receipts and invoices, detailing the configured full-hour price and the
 * applicable 20-minute increment reached according to the customer's actual stay duration.
 * 
 * Requirement examples:
 * - 20 mins of 20 EGP tier -> "20 دقيقة: 7 ج.م (السعر الكامل: 20 ج.م)"
 * - 40 mins of 20 EGP tier -> "40 دقيقة: 14 ج.م إجمالي تراكمي (السعر الكامل: 20 ج.م)"
 * - 60 mins of 20 EGP tier -> "60 دقيقة: 20 ج.م إجمالي تراكمي (السعر الكامل: 20 ج.م)"
 * 
 * @param {object} item Breakdown row from calculateProgressiveStayCost
 * @returns {string} Explanatory description
 */
function formatBreakdownRowExplanation(item) {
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

/**
 * Returns structured lines for an hourly tier breakdown row (Tier title with configured price, and completed increment line)
 * 
 * Example:
 * [ "الساعة السابعة — السعر الكامل: 20 ج.م", "20 دقيقة: 7 ج.م" ]
 * [ "الساعة السابعة — السعر الكامل: 20 ج.م", "40 دقيقة: 14 ج.م إجمالي تراكمي" ]
 * [ "الساعة السابعة — السعر الكامل: 20 ج.م", "60 دقيقة: 20 ج.م إجمالي تراكمي" ]
 * 
 * @param {object} item 
 * @returns {Array<string>}
 */
function formatBreakdownRowDetailedLines(item) {
  if (!item) return [];
  const baseOrdinal = formatArabicHourOrdinal(item.hour);
  const rate = Math.round(Number(item.rate) || 0);
  const cost = Math.round(Number(item.cost) || 0);
  const header = `${baseOrdinal} — السعر الكامل: ${rate} ج.م`;

  if (item.isFree || rate === 0) {
    return [header, 'شريحة مجانية بالكامل (0 ج.م)'];
  }
  if (item.minChargeApplied) {
    return [header, `تطبيق الحد الأدنى للساعة الأولى: ${cost} ج.م`];
  }

  const mins = Math.round(Number(item.minutes) || 0);
  const incs = (item.completedIncrements !== undefined)
    ? item.completedIncrements
    : (mins >= 60 ? 3 : (mins >= 40 ? 2 : (mins >= 20 ? 1 : 0)));

  if (item.isFullHour || mins >= 60 || incs === 3) {
    return [header, `60 دقيقة: ${cost} ج.م إجمالي تراكمي`];
  }
  if (incs === 2) {
    return [header, `40 دقيقة: ${cost} ج.م إجمالي تراكمي`];
  }
  if (incs === 1) {
    return [header, `20 دقيقة: ${cost} ج.م`];
  }
  return [header, '0–19 دقيقة: 0 ج.م'];
}

/**
 * Validates and normalizes pricing tiers
 * Throws explicit descriptive errors on invalid, negative, or infinite values.
 * 
 * @param {Array|string} rawTiers 
 * @param {number} [defaultRate=25] Fallback rate when rawTiers is empty
 * @returns {Array<{ hour: number, price: number, isFree: boolean }>}
 */
function normalizePricingTiers(rawTiers, defaultRate = 25) {
  const fallback = Math.max(0, Math.round(Number(defaultRate) || 25));
  let list = [];
  if (typeof rawTiers === 'string') {
    try { list = JSON.parse(rawTiers); } catch { list = []; }
  } else if (Array.isArray(rawTiers)) {
    list = rawTiers;
  }

  if (!list || list.length === 0) {
    // Standard default single tier
    return [{ hour: 1, price: fallback, isFree: fallback === 0 }];
  }

  const normalized = list.map((t, idx) => {
    const rawHour = t.hour ?? t.hourNumber;
    const hour = parseInt(rawHour, 10);
    if (isNaN(hour) || hour < 1) {
      throw new Error(`رقم الساعة بالشريحة ${idx + 1} غير صالح (يجب أن يكون 1 أو أكثر)`);
    }

    const rawPrice = Number(t.price);
    if (isNaN(rawPrice) || !isFinite(rawPrice) || rawPrice < 0) {
      throw new Error(`سعر الشريحة للساعة ${hour} يجب أن يكون قيمة مالية موجبة أو صفر (non-negative)`);
    }

    const price = Math.round(rawPrice * 100) / 100;
    return {
      hour,
      price,
      isFree: price === 0
    };
  });

  // Deduplicate hour numbers, keeping the last specified
  const map = new Map();
  normalized.forEach(t => map.set(t.hour, t));
  return Array.from(map.values()).sort((a, b) => a.hour - b.hour);
}

/**
 * Pure calculation function for stay cost
 * Supports both:
 *  1. calculateProgressiveStayCost(checkInTimestamp, checkOutTimestamp, pricingVersion, options)
 *  2. calculateProgressiveStayCost(totalMinutesNumber, pricingVersion, options)
 * 
 * @param {string|Date|number} checkInTimestamp Or elapsed minutes as number
 * @param {string|Date|object} checkOutTimestamp Or pricingVersion if duration passed as 1st arg
 * @param {object} [pricingVersion] 
 * @param {object} [options] 
 * @returns {object} Progressive calculation breakdown
 */
function calculateProgressiveStayCost(checkInTimestamp, checkOutTimestamp = new Date(), pricingVersion = null, options = {}) {
  let version = pricingVersion;
  let totalMinutes = 60;

  if (typeof checkInTimestamp === 'number') {
    totalMinutes = Math.max(1, Math.round(checkInTimestamp));
    if (checkOutTimestamp && typeof checkOutTimestamp === 'object' && !(checkOutTimestamp instanceof Date)) {
      version = checkOutTimestamp;
      if (pricingVersion && typeof pricingVersion === 'object') {
        options = pricingVersion;
      }
    }
  } else if (checkInTimestamp) {
    // Support HH:MM or HH:MM:SS format strings (e.g. checkIn at "11:00" and calculation at "19:40")
    const timeRegex = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/;
    const matchStart = typeof checkInTimestamp === 'string' ? checkInTimestamp.match(timeRegex) : null;
    const matchEnd = typeof checkOutTimestamp === 'string' ? checkOutTimestamp.match(timeRegex) : null;

    if (matchStart && matchEnd) {
      const startMins = parseInt(matchStart[1], 10) * 60 + parseInt(matchStart[2], 10);
      const endMins = parseInt(matchEnd[1], 10) * 60 + parseInt(matchEnd[2], 10);
      let diff = endMins - startMins;
      if (diff < 0) diff += 24 * 60; // crossed midnight
      totalMinutes = Math.max(1, diff);
    } else {
      const start = new Date(checkInTimestamp);
      const end = new Date(checkOutTimestamp);
      if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
        const diffMs = Math.max(0, end.getTime() - start.getTime());
        totalMinutes = Math.max(1, Math.round(diffMs / 60000));
      }
    }
  }

  const fallbackHourlyRate = (options && Number(options.hourlyRate) > 0)
    ? Number(options.hourlyRate)
    : ((version && Number(version.hourlyRate) > 0)
        ? Number(version.hourlyRate)
        : (options && Number(options.defaultRate) > 0 ? Number(options.defaultRate) : 25));

  version = version || {};

  let isFallbackPricing = false;
  let fallbackReason = null;
  let tiers;

  try {
    const raw = version.tiers || version.tiersJson;
    if (!raw) {
      isFallbackPricing = true;
      fallbackReason = 'NO_SCHEDULE_CONFIGURED';
      tiers = [{ hour: 1, price: fallbackHourlyRate, isFree: fallbackHourlyRate === 0 }];
    } else {
      let parsed = raw;
      if (typeof raw === 'string') {
        try { parsed = JSON.parse(raw); } catch { parsed = null; }
      }
      if (!parsed || !Array.isArray(parsed) || parsed.length === 0) {
        isFallbackPricing = true;
        fallbackReason = 'INVALID_OR_EMPTY_TIERS_CONFIG';
        tiers = [{ hour: 1, price: fallbackHourlyRate, isFree: fallbackHourlyRate === 0 }];
      } else {
        tiers = normalizePricingTiers(parsed, fallbackHourlyRate);
      }
    }
  } catch (err) {
    console.warn(`[PricingEngine] Invalid pricing configuration detected (${err.message}). Explicitly falling back to default progressive 20-minute billing at ${fallbackHourlyRate} EGP/hr.`);
    isFallbackPricing = true;
    fallbackReason = 'CORRUPTED_TIERS_FALLBACK: ' + err.message;
    tiers = [{ hour: 1, price: fallbackHourlyRate, isFree: fallbackHourlyRate === 0 }];
  }

  const postFinalTierMode = version.postFinalTierMode || 'repeat_last'; // 'repeat_last' | 'fixed_rate'
  const postFinalTierRate = Number(version.postFinalTierRate) >= 0 ? Number(version.postFinalTierRate) : fallbackHourlyRate;
  const partialHourPolicy = version.partialHourPolicy || 'prorated'; // 'prorated' | 'full_hour'
  const minChargePolicy = version.minChargePolicy || 'none'; // 'first_hour' | 'none' | 'fixed_minimum'
  const minChargeAmount = Number(version.minChargeAmount) || (minChargePolicy === 'first_hour' ? (tiers[0]?.price || fallbackHourlyRate) : 0);

  const durationText = formatArabicDuration(totalMinutes);

  // Map tiers by hour number for direct O(1) lookup
  const tiersMap = new Map();
  tiers.forEach(t => tiersMap.set(t.hour, t.price));
  const maxConfiguredHour = tiers.length > 0 ? tiers[tiers.length - 1].hour : 1;
  const finalTierPrice = tiers.length > 0 ? tiers[tiers.length - 1].price : fallbackHourlyRate;

  const breakdown = [];
  let calculatedTimeCost = 0;
  let remainingMinutes = totalMinutes;
  let currentHour = 1;

  // Initial hour minimum charge check (if stay <= 60 minutes)
  const isFirstHourMinimumApplicable = (minChargePolicy === 'first_hour' && totalMinutes <= 60);

  if (isFirstHourMinimumApplicable) {
    const h1Rate = tiersMap.has(1) ? tiersMap.get(1) : finalTierPrice;
    calculatedTimeCost = h1Rate;
    const tierCalc = calculateTierCost(totalMinutes, h1Rate, partialHourPolicy);
    breakdown.push({
      hour: 1,
      minutes: totalMinutes,
      billableMinutes: 60,
      rate: h1Rate,
      incrementPrice: tierCalc.incrementPrice,
      intervals: tierCalc.intervals,
      completedIncrements: tierCalc.completedIncrements,
      cost: h1Rate,
      isFree: h1Rate === 0,
      isFullHour: totalMinutes >= 60,
      minChargeApplied: totalMinutes < 60
    });
  } else {
    while (remainingMinutes > 0) {
      const minutesInThisHour = Math.min(60, remainingMinutes);
      remainingMinutes -= minutesInThisHour;

      // Determine rate for this hour
      let hourRate = fallbackHourlyRate;
      if (tiersMap.has(currentHour)) {
        hourRate = tiersMap.get(currentHour);
      } else {
        // Subsequent hours after the last configured tier
        if (postFinalTierMode === 'fixed_rate') {
          hourRate = postFinalTierRate;
        } else {
          // 'repeat_last' (default)
          hourRate = finalTierPrice;
        }
      }

      const tierCalc = calculateTierCost(minutesInThisHour, hourRate, partialHourPolicy);

      calculatedTimeCost += tierCalc.cost;
      breakdown.push({
        hour: currentHour,
        minutes: minutesInThisHour,
        billableMinutes: tierCalc.billableMinutes,
        rate: hourRate,
        incrementPrice: tierCalc.incrementPrice,
        intervals: tierCalc.intervals,
        completedIncrements: tierCalc.completedIncrements,
        cost: tierCalc.cost,
        isFree: hourRate === 0,
        isFullHour: tierCalc.isFullHour,
        minChargeApplied: false
      });

      currentHour++;
    }
  }

  // Handle fixed minimum charge policy if configured
  if (minChargePolicy === 'fixed_minimum' && calculatedTimeCost < minChargeAmount) {
    calculatedTimeCost = minChargeAmount;
  }

  // Ensure calculatedTimeCost is an exact integer EGP
  calculatedTimeCost = Math.round(calculatedTimeCost);

  const freeTiersCount = breakdown.filter(b => b.isFree).length;
  const billableMinutes = (isFirstHourMinimumApplicable && totalMinutes < 60)
    ? 60
    : breakdown.reduce((sum, b) => sum + (b.billableMinutes || 0), 0);

  return {
    durationMinutes: totalMinutes,
    durationText,
    timeCost: calculatedTimeCost,
    totalStayCost: calculatedTimeCost,
    breakdown,
    hourlyBreakdown: breakdown,
    pricingVersionId: version.id || 'default_fallback',
    pricingVersionNumber: version.versionNumber || 1,
    minChargeApplied: isFirstHourMinimumApplicable && totalMinutes < 60,
    minimumChargeApplied: isFirstHourMinimumApplicable && totalMinutes < 60,
    billableMinutes,
    freeTiersApplied: freeTiersCount,
    partialHourPolicy,
    postFinalTierMode,
    isFallbackPricing,
    fallbackReason,
    pricingPolicy: 'progressive_20_minute'
  };
}

/**
 * Complete session billing calculation (Time + Wi-Fi + Orders - Discount)
 * Drop-in drop replacement and super-set of calculateDurationAndCost
 * 
 * @param {string|Date|number} checkInTimestamp 
 * @param {string|Date} checkOutTimestamp 
 * @param {object} pricingVersion 
 * @param {number} [wifiCardsCount=1] 
 * @param {Array} [orders=[]] 
 * @param {number} [discount=0] 
 * @returns {object} Full billing result compatible with POS receipt & invoice schemas
 */
function calculateFullSessionCost(checkInTimestamp, checkOutTimestamp = new Date(), pricingVersion = null, wifiCardsCount = 1, orders = [], discount = 0, options = {}) {
  let pv = pricingVersion;
  let totalCards = wifiCardsCount;
  let ords = orders;
  let disc = discount;
  let opts = options;

  let timeResult;
  if (typeof checkInTimestamp === 'number') {
    if (checkOutTimestamp && typeof checkOutTimestamp === 'object' && !(checkOutTimestamp instanceof Date)) {
      pv = checkOutTimestamp;
      totalCards = (typeof pricingVersion === 'number') ? pricingVersion : 1;
      ords = Array.isArray(wifiCardsCount) ? wifiCardsCount : [];
      disc = typeof orders === 'number' ? orders : (typeof discount === 'number' ? discount : 0);
      opts = typeof discount === 'object' ? discount : (typeof orders === 'object' && !Array.isArray(orders) ? orders : options);
    }
    timeResult = calculateProgressiveStayCost(checkInTimestamp, pv, opts);
  } else {
    timeResult = calculateProgressiveStayCost(checkInTimestamp, checkOutTimestamp, pv, opts);
  }

  const finalCards = Math.max(1, Number(totalCards) || 1);
  const extraCards = Math.max(0, finalCards - 1);
  const wifiFee = extraCards * 5;

  const ordersList = Array.isArray(ords) ? ords : [];
  const ordersTotal = Math.round(ordersList.reduce((sum, o) => sum + (Number(o.price) || 0), 0) * 10) / 10;

  const discountAmount = Math.max(0, Number(disc) || 0);

  const subtotal = Math.round(timeResult.timeCost + wifiFee + ordersTotal);
  const totalCost = Math.max(0, Math.round(subtotal - discountAmount));

  // Representative hourlyRate for legacy schema display (Hour 1 rate or effective rate)
  const legacyRate = timeResult.breakdown.length > 0 ? timeResult.breakdown[0].rate : 25;

  return {
    durationText: timeResult.durationText,
    durationMinutes: timeResult.durationMinutes,
    hourlyRate: legacyRate,
    timeCost: timeResult.timeCost,
    stayCost: timeResult.timeCost,
    totalStayCost: timeResult.timeCost,
    wifiCardsCount: totalCards,
    extraCards,
    wifiFee,
    orders: ordersList,
    ordersTotal,
    subtotal,
    discount: discountAmount,
    totalCost,
    totalFinal: totalCost,
    pricingVersionId: timeResult.pricingVersionId,
    pricingVersionNumber: timeResult.pricingVersionNumber,
    pricingBreakdown: timeResult.breakdown,
    hourlyBreakdown: timeResult.breakdown,
    minChargeApplied: timeResult.minChargeApplied
  };
}

module.exports = {
  formatArabicDuration,
  formatClearArabicDuration,
  formatArabicHourOrdinal,
  formatBreakdownRowDescription,
  formatBreakdownRowExplanation,
  formatBreakdownRowDetailedLines,
  normalizePricingTiers,
  calculateTierCost,
  calculateProgressiveStayCost,
  calculateFullSessionCost
};
