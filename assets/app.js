/* 정산 누락 1분 판독기 — 클라이언트 사이드 전용 (서버 전송 0%) */
(function () {
  'use strict';

  var DEFAULT_RATES = { '스마트스토어': 5, '쿠팡': 11, '배달앱': 12, '기타': 8 };
  var RATE_KEYS = ['스마트스토어', '쿠팡', '배달앱', '기타'];
  var CANCEL_RE = /(취소|환불|반품|철회|cancel|refund|return)/i;
  var TOTAL_RE = /^(합계|총계|소계|TOTAL|SUM)/i;

  /* ─────────────────────────── 컬럼 역할 정의 ─────────────────────────── */
  var ORDER_ROLES = [
    { key: 'orderId', label: '주문번호', required: true, kw: ['주문번호', '주문 번호', '주문id', '주문코드', '주문no', '상품주문번호', 'orderid', 'order id', 'orderno', 'order no'] },
    { key: 'orderDate', label: '주문일', required: false, kw: ['주문일', '주문일시', '주문일자', '결제일', '결제일시', '결제일자', '판매일', '주문시간', 'orderdate', 'order date', 'date'] },
    { key: 'paid', label: '결제금액', required: true, kw: ['결제금액', '결제 금액', '실결제금액', '총결제금액', '결제액', '주문금액', '주문 금액', '판매금액', '판매가', '상품금액', 'amount', 'price'] },
    { key: 'channel', label: '채널/플랫폼', required: false, kw: ['채널', '플랫폼', '판매처', '스토어', 'site', 'channel', 'platform'] },
    { key: 'status', label: '주문상태', required: false, kw: ['주문상태', '상태', '처리상태', '배송상태', '진행상태', 'status', 'state'] },
    { key: 'product', label: '상품명', required: false, kw: ['상품명', '상품', '품목', '제품명', 'product', 'item'] }
  ];
  var STL_ROLES = [
    { key: 'orderId', label: '주문번호', required: true, kw: ['주문번호', '주문 번호', '주문id', '주문코드', '주문no', '상품주문번호', 'orderid', 'order id', 'orderno', 'order no'] },
    { key: 'settleAmount', label: '정산(입금)금액', required: true, kw: ['정산금액', '정산 금액', '정산액', '입금금액', '입금 금액', '입금액', '지급액', '실정산금액', '정산(입금)금액', '정산예정금액', '정산금', 'payout', 'settlement'] },
    { key: 'fee', label: '수수료', required: false, kw: ['수수료', '수수료금액', '수수료(원)', '판매수수료', '중개수수료', '요금', 'fee', 'commission'] },
    { key: 'settleDate', label: '정산일', required: false, kw: ['정산일', '정산일자', '정산일시', '입금일', '입금일자', '지급일', '지급일자', '정산예정일', 'settledate', 'payoutdate'] },
    { key: 'channel', label: '채널/플랫폼', required: false, kw: ['채널', '플랫폼', '판매처', '스토어', 'site', 'channel', 'platform'] }
  ];

  var BADGE_CLASS = {
    normal: 'badge-normal',
    pending: 'badge-pending',
    missing: 'badge-missing',
    mismatch: 'badge-mismatch',
    fee_excess: 'badge-fee',
    fee_under: 'badge-fee',
    delayed: 'badge-delayed',
    delayed_unpaid: 'badge-delayed',
    duplicate: 'badge-duplicate',
    excluded_settled: 'badge-excluded_settled',
    orphan: 'badge-orphan',
    excluded: 'badge-excluded'
  };

  var TAB_DEFS = [
    { key: 'all', label: '전체' },
    { key: 'missing', label: '정산 누락', alert: true },
    { key: 'mismatch', label: '금액 불일치', alert: true },
    { key: 'fee', label: '수수료 오차', alert: true },
    { key: 'anomaly', label: '중복·이상', alert: true }
  ];
  var TAB_FILTERS = {
    all: function () { return true; },
    missing: function (r) { return r.category === 'missing'; },
    mismatch: function (r) { return r.category === 'mismatch'; },
    fee: function (r) { return r.category === 'fee'; },
    anomaly: function (r) { return r.category === 'anomaly'; }
  };

  var COLUMNS = [
    { key: 'priority', label: '유형', width: 92 },
    { key: 'orderId', label: '주문번호', width: 146 },
    { key: 'channelRaw', label: '채널', width: 92 },
    { key: 'orderDate', label: '주문일', width: 92 },
    { key: 'paid', label: '결제금액', num: true, width: 78 },
    { key: 'settleAmount', label: '정산금액', num: true, width: 90 },
    { key: 'fee', label: '수수료', num: true, width: 82 },
    { key: 'diff', label: '차액', num: true, width: 84 },
    { key: 'settleDate', label: '정산일', width: 112 },
    { key: 'reason', label: '사유', width: 206 },
    { key: '__action', label: '문의', sortable: false, width: 86 }
  ];

  var state = {
    source: null,
    config: { asOf: todayIso(), cycleDays: 7, graceDays: 7, missingAfterDays: 15, rates: Object.assign({}, DEFAULT_RATES) },
    orders: null,
    settlements: null,
    result: null,
    tab: 'all',
    search: '',
    sort: { key: 'priority', dir: 'asc' },
    inquiryRow: null
  };

  /* ─────────────────────────── 유틸 ─────────────────────────── */
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function todayIso() { var d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function trimStr(v) { return v == null ? '' : String(v).trim(); }
  function fmtNum(n) { return Number(n || 0).toLocaleString('ko-KR'); }
  function won(n) { return fmtNum(Math.round(Number(n) || 0)) + '원'; }
  function dayMs(iso) {
    var p = iso.split('-');
    return Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  function diffDays(fromIso, toIso) { return Math.round((dayMs(toIso) - dayMs(fromIso)) / 86400000); }
  function addDays(iso, n) {
    var dt = new Date(dayMs(iso) + n * 86400000);
    return dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate());
  }
  function debounce(fn, ms) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  }

  function normalizeId(v) {
    if (v === null || v === undefined) return '';
    var s = String(v).trim();
    if (!s) return '';
    if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
    if (/^'.*'$/.test(s)) s = s.slice(1, -1);
    s = s.replace(/\s+/g, '').toUpperCase();
    if (TOTAL_RE.test(s)) return s;
    return s;
  }

  function parseMoney(v) {
    if (v === null || v === undefined || v === '') return NaN;
    if (typeof v === 'number') return isFinite(v) ? v : NaN;
    var s = String(v).trim().replace(/[₩원,\s]/g, '');
    if (/^\(.+\)$/.test(s)) s = '-' + s.slice(1, -1);
    if (s === '' || s === '-') return NaN;
    var n = Number(s);
    return isFinite(n) ? n : NaN;
  }

  /* 엑셀 시리얼 넘버·문자열·Date 모두 'YYYY-MM-DD' 로 */
  function toIso(v) {
    if (v === null || v === undefined || v === '') return null;
    if (v instanceof Date && !isNaN(v)) return v.getFullYear() + '-' + pad2(v.getMonth() + 1) + '-' + pad2(v.getDate());
    if (typeof v === 'number' && isFinite(v)) {
      if (v > 20000 && v < 80000 && typeof XLSX !== 'undefined' && XLSX.SSF && XLSX.SSF.parse_date_code) {
        var dc = XLSX.SSF.parse_date_code(v);
        if (dc && dc.y) return dc.y + '-' + pad2(dc.m) + '-' + pad2(dc.d);
      }
      var ns = String(Math.trunc(v));
      if (/^\d{8}$/.test(ns)) return ns.slice(0, 4) + '-' + ns.slice(4, 6) + '-' + ns.slice(6, 8);
      return null;
    }
    var s = String(v).trim();
    var m = s.match(/(\d{4})[.\-\/년]\s*(\d{1,2})[.\-\/월]\s*(\d{1,2})/);
    if (m) {
      var mm = Number(m[2]), dd = Number(m[3]);
      if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) return m[1] + '-' + pad2(mm) + '-' + pad2(dd);
    }
    m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
    return null;
  }

  function groupChannel(raw) {
    var s = String(raw || '').toLowerCase();
    if (!s) return '기타';
    if (/배달|배민|요기요|쿠팡이츠|땡겨|지금픽|먹깨비/.test(s)) return '배달앱';
    if (/스마트스토어|스마트|네이버|naver|smart/.test(s)) return '스마트스토어';
    if (/쿠팡|coupang|로켓/.test(s)) return '쿠팡';
    return '기타';
  }

  /* ─────────────────────────── 컬럼 자동 매핑 ─────────────────────────── */
  function normKw(s) { return String(s || '').toLowerCase().replace(/\s+/g, ''); }

  function scoreHeader(header, kws) {
    var h = normKw(header).replace(/^﻿/, '');
    if (!h) return 0;
    var best = 0;
    for (var i = 0; i < kws.length; i++) {
      var k = normKw(kws[i]);
      if (!k) continue;
      if (h === k) best = Math.max(best, 100 + k.length);
      else if (h.indexOf(k) >= 0) best = Math.max(best, 40 + k.length * 2 - (h.length - k.length));
      else if (k.indexOf(h) >= 0 && h.length >= 2) best = Math.max(best, 20 + h.length);
    }
    return best;
  }

  function guessMapping(headers, kind) {
    var roles = kind === 'orders' ? ORDER_ROLES : STL_ROLES;
    var used = {};
    var map = {};
    for (var r = 0; r < roles.length; r++) {
      var role = roles[r];
      var bestI = -1, bestS = 0;
      for (var i = 0; i < headers.length; i++) {
        if (used[i]) continue;
        var sc = scoreHeader(headers[i], role.kw);
        if (sc > bestS) { bestS = sc; bestI = i; }
      }
      if (bestI >= 0 && bestS >= 20) { map[role.key] = bestI; used[bestI] = true; }
      else map[role.key] = -1;
    }
    return map;
  }

  /* ─────────────────────────── 표(헤더) 자동 인식 ─────────────────────────── */
  function cleanHeaders(row, maxLen) {
    var seen = {};
    var out = [];
    for (var i = 0; i < maxLen; i++) {
      var v = row && row[i] != null ? String(row[i]).replace(/^\uFEFF/, '').replace(/\s+/g, ' ').trim() : '';
      if (!v) v = '컬럼 ' + (i + 1);
      if (seen[v]) { seen[v] += 1; v = v + ' (' + seen[v] + ')'; }
      else seen[v] = 1;
      out.push(v);
    }
    return out;
  }

  function detectTable(rows2d, kind) {
    var roles = kind === 'orders' ? ORDER_ROLES : STL_ROLES;
    var scan = Math.min(rows2d.length, 25);
    var bestIdx = -1, bestScore = -1;
    for (var i = 0; i < scan; i++) {
      var row = rows2d[i] || [];
      var cells = row.map(function (c) { return c == null ? '' : String(c).trim(); }).filter(Boolean);
      if (cells.length < 2) continue;
      var score = 0;
      for (var c = 0; c < cells.length; c++) {
        var matched = false;
        for (var r = 0; r < roles.length; r++) {
          if (scoreHeader(cells[c], roles[r].kw) >= 20) { matched = true; break; }
        }
        if (matched) score += 2;
      }
      var numericCells = cells.filter(function (x) { return /^[\d,.\-₩원%\s]+$/.test(x); }).length;
      if (numericCells >= cells.length - 1) score -= 6;
      if (cells.some(function (x) { return /주문번호|주문일|결제금액|정산금액|정산일|수수료|order/i.test(x); })) score += 3;
      if (score > bestScore) { bestScore = score; bestIdx = i; }
    }
    if (bestIdx < 0 || bestScore <= 0) {
      bestIdx = 0;
      for (var j = 0; j < scan; j++) {
        var rr = (rows2d[j] || []).filter(function (x) { return x != null && String(x).trim() !== ''; });
        if (rr.length >= 2) { bestIdx = j; break; }
      }
    }
    var headerRow = rows2d[bestIdx] || [];
    var maxLen = headerRow.length;
    for (var k = bestIdx + 1; k < Math.min(rows2d.length, bestIdx + 40); k++) {
      if ((rows2d[k] || []).length > maxLen) maxLen = rows2d[k].length;
    }
    if (maxLen === 0) maxLen = 1;
    var headers = cleanHeaders(headerRow, maxLen);
    var dataRows = [];
    for (var d = bestIdx + 1; d < rows2d.length; d++) {
      var raw = rows2d[d] || [];
      var padded = [];
      var any = false;
      for (var x = 0; x < maxLen; x++) {
        var val = raw[x] === undefined ? null : raw[x];
        if (val !== null && String(val).trim() !== '') any = true;
        padded.push(val);
      }
      if (any) dataRows.push(padded);
    }
    return { headers: headers, rows: dataRows, headerRowIndex: bestIdx, score: bestScore };
  }

  function sheetToRows(ws) {
    var aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
    return aoa.map(function (r) { return Array.isArray(r) ? r : []; });
  }

  function pickBestSheet(wb, kind) {
    var bestName = wb.SheetNames[0], bestScore = -Infinity;
    for (var i = 0; i < wb.SheetNames.length; i++) {
      var name = wb.SheetNames[i];
      var t = detectTable(sheetToRows(wb.Sheets[name]), kind);
      if (t.score > bestScore) { bestScore = t.score; bestName = name; }
    }
    return bestName;
  }

  /* ─────────────────────────── 핵심 판독 로직 ─────────────────────────── */
  function analyze(ordersTable, stlTable, rawConfig, meta) {
    meta = meta || {};
    var config = {
      asOf: rawConfig.asOf || '',
      cycleDays: Number(rawConfig.cycleDays),
      graceDays: Number(rawConfig.graceDays),
      missingAfterDays: Number(rawConfig.missingAfterDays),
      rates: Object.assign({}, DEFAULT_RATES, rawConfig.rates || {})
    };
    if (!isFinite(config.cycleDays) || config.cycleDays < 0) config.cycleDays = 7;
    if (!isFinite(config.graceDays) || config.graceDays < 0) config.graceDays = 7;
    if (!isFinite(config.missingAfterDays) || config.missingAfterDays < 1) config.missingAfterDays = 15;

    var om = ordersTable.mapping || {};
    var sm = stlTable.mapping || {};
    function cell(row, idx) { return idx != null && idx >= 0 ? row[idx] : undefined; }

    /* 1) 주문 정리 */
    var orders = [];
    var orderSeen = {};
    var oRows = ordersTable.rows || [];
    for (var i = 0; i < oRows.length; i++) {
      var row = oRows[i] || [];
      var oid = normalizeId(cell(row, om.orderId));
      if (!oid) continue;
      if (TOTAL_RE.test(oid)) continue;
      if (orderSeen[oid]) continue;
      orderSeen[oid] = true;
      var paidRaw = parseMoney(cell(row, om.paid));
      var channelRaw = trimStr(cell(row, om.channel)) || '기타';
      orders.push({
        orderId: oid,
        orderDate: toIso(cell(row, om.orderDate)),
        channelRaw: channelRaw,
        group: groupChannel(channelRaw),
        statusRaw: trimStr(cell(row, om.status)),
        product: trimStr(cell(row, om.product)),
        paid: isFinite(paidRaw) ? paidRaw : null
      });
    }

    /* 2) 정산 정리 */
    var stlByOrder = {};
    var orphans = [];
    var sRows = stlTable.rows || [];
    var settlementRowCount = 0;
    for (var j = 0; j < sRows.length; j++) {
      var srow = sRows[j] || [];
      var soid = normalizeId(cell(srow, sm.orderId));
      if (!soid) continue;
      if (TOTAL_RE.test(soid)) continue;
      var amt = parseMoney(cell(srow, sm.settleAmount));
      var feeV = parseMoney(cell(srow, sm.fee));
      var rec = {
        orderId: soid,
        amount: isFinite(amt) ? amt : 0,
        fee: isFinite(feeV) ? feeV : null,
        date: toIso(cell(srow, sm.settleDate)),
        channelRaw: trimStr(cell(srow, sm.channel))
      };
      settlementRowCount += 1;
      if (!orderSeen[soid]) {
        orphans.push(rec);
      } else {
        if (!stlByOrder[soid]) stlByOrder[soid] = [];
        stlByOrder[soid].push(rec);
      }
    }

    /* 3) 주문별 판정 */
    var rowsOut = [];
    var seq = 0;
    for (var oi = 0; oi < orders.length; oi++) {
      var o = orders[oi];
      var rate = config.rates[o.group] != null ? Number(config.rates[o.group]) : Number(config.rates['기타']);
      if (!isFinite(rate)) rate = 0;
      var paid = o.paid != null ? o.paid : 0;
      var expectedFee = Math.round(paid * rate / 100);
      var expectedNet = paid - expectedFee;
      var dueDate = o.orderDate ? addDays(o.orderDate, config.cycleDays) : null;
      var stls = stlByOrder[o.orderId] || [];
      var excluded = CANCEL_RE.test(o.statusRaw);
      var r = {
        _seq: seq++,
        type: 'normal', typeLabel: '정상', category: 'normal', priority: 8, inquiry: false,
        orderId: o.orderId, channelRaw: o.channelRaw, group: o.group,
        orderDate: o.orderDate, product: o.product, statusRaw: o.statusRaw,
        paid: o.paid, rate: rate, expectedFee: expectedFee, expectedNet: expectedNet, dueDate: dueDate,
        settleDate: null, settleAmount: null, fee: null, settleCount: 0,
        shortfall: 0, overpaid: 0, delayDays: 0, overdueDays: 0,
        reason: '', _uid: ''
      };

      if (excluded) {
        if (stls.length) {
          var exTotal = 0, exFee = 0, exFeeKnown = true;
          for (var e1 = 0; e1 < stls.length; e1++) { exTotal += stls[e1].amount; if (stls[e1].fee == null) exFeeKnown = false; else exFee += stls[e1].fee; }
          r.type = 'excluded_settled'; r.typeLabel = '제외주문 정산'; r.category = 'anomaly'; r.priority = 4; r.inquiry = true;
          r.settleCount = stls.length; r.settleAmount = exTotal; r.fee = exFeeKnown ? exFee : null; r.settleDate = stls[0].date;
          r.overpaid = Math.max(0, exTotal);
          r.reason = '취소·환불 주문(' + (o.statusRaw || '취소') + ')인데 정산 ' + stls.length + '건(' + won(exTotal) + ')이 확인됨 — 환수 여부 확인 필요';
        } else {
          r.type = 'excluded'; r.typeLabel = '정산 제외'; r.category = 'excluded'; r.priority = 6;
          r.reason = '취소·환불 주문(' + (o.statusRaw || '취소') + ') — 정산 대상에서 제외';
        }
        rowsOut.push(r); continue;
      }

      if (stls.length === 0) {
        if (dueDate && config.asOf) {
          var overdue = diffDays(dueDate, config.asOf);
          if (overdue >= config.missingAfterDays) {
            r.type = 'missing'; r.typeLabel = '정산 누락'; r.category = 'missing'; r.priority = 0; r.inquiry = true;
            r.shortfall = expectedNet; r.overdueDays = overdue;
            r.reason = '정산 예정일(' + dueDate + ')을 ' + overdue + '일 넘겼는데 정산 내역 없음 · 미지급 추정 ' + won(expectedNet);
          } else if (overdue > 0) {
            r.type = 'delayed_unpaid'; r.typeLabel = '정산 지연'; r.category = 'anomaly'; r.priority = 3; r.inquiry = true;
            r.shortfall = expectedNet; r.overdueDays = overdue; r.delayDays = overdue;
            r.reason = '정산 예정일(' + dueDate + ') 경과 ' + overdue + '일 · 아직 미입금 (예상 ' + won(expectedNet) + ')';
          } else {
            r.type = 'pending'; r.typeLabel = '정산 대기'; r.category = 'pending'; r.priority = 7;
            r.reason = '정산 예정일(' + dueDate + ') 이전 — 정상 대기';
          }
        } else {
          r.type = 'missing'; r.typeLabel = '정산 누락'; r.category = 'missing'; r.priority = 0; r.inquiry = true;
          r.shortfall = expectedNet;
          r.reason = '정산 내역 없음 · 미지급 추정 ' + won(expectedNet);
        }
        rowsOut.push(r); continue;
      }

      var totalSettle = 0, totalFee = 0, feeKnown = true;
      for (var s1 = 0; s1 < stls.length; s1++) { totalSettle += stls[s1].amount; if (stls[s1].fee == null) feeKnown = false; else totalFee += stls[s1].fee; }
      r.settleCount = stls.length; r.settleAmount = totalSettle; r.fee = feeKnown ? totalFee : null; r.settleDate = stls[0].date;

      if (stls.length >= 2) {
        var over = Math.max(0, totalSettle - expectedNet);
        r.type = 'duplicate'; r.typeLabel = '중복 정산'; r.category = 'anomaly'; r.priority = 4; r.inquiry = true; r.overpaid = over;
        r.reason = '동일 주문에 정산 ' + stls.length + '건 중복 입금(합계 ' + won(totalSettle) + ') · 정상 1건 기준 초과 ' + won(over);
        rowsOut.push(r); continue;
      }

      var s = stls[0];
      var actualFee = s.fee;
      var flagged = false;
      if (actualFee !== null && paid > 0) {
        var feeDiff = actualFee - expectedFee;
        var feeTol = Math.max(100, paid * 0.005);
        if (feeDiff > feeTol) {
          r.type = 'fee_excess'; r.typeLabel = '수수료 초과'; r.category = 'fee'; r.priority = 2; r.inquiry = true; flagged = true;
          r.shortfall = feeDiff;
          r.reason = '수수료 ' + won(actualFee) + '(' + (actualFee / paid * 100).toFixed(1) + '%)이 기준 ' + rate + '%(' + won(expectedFee) + ')보다 ' + won(feeDiff) + ' 초과 차감';
        } else if (feeDiff < -feeTol) {
          r.type = 'fee_under'; r.typeLabel = '수수료 과소'; r.category = 'fee'; r.priority = 2; r.inquiry = true; flagged = true;
          r.overpaid = -feeDiff;
          r.reason = '수수료 ' + won(actualFee) + '(' + (actualFee / paid * 100).toFixed(1) + '%)이 기준 ' + rate + '%(' + won(expectedFee) + ')보다 ' + won(-feeDiff) + ' 적게 차감 — 과다 정산 여부 확인';
        }
      }

      var netBase = actualFee !== null ? (paid - actualFee) : expectedNet;
      var amtDiff = totalSettle - netBase; /* + 면 더 많이 받음 */
      if (!flagged && Math.abs(amtDiff) > 1) {
        r.type = 'mismatch'; r.typeLabel = '금액 불일치'; r.category = 'mismatch'; r.priority = 1; r.inquiry = true; flagged = true;
        if (amtDiff < 0) {
          r.shortfall = -amtDiff;
          r.reason = '정산금액 ' + won(totalSettle) + '이 예상 ' + won(netBase) + '보다 ' + won(-amtDiff) + ' 적음' + (actualFee === null ? ' (수수료 미기재 → 기준 수수료 반영)' : '');
        } else {
          r.overpaid = amtDiff;
          r.reason = '정산금액 ' + won(totalSettle) + '이 예상 ' + won(netBase) + '보다 ' + won(amtDiff) + ' 많음 — 타 주문 합산·과다 입금 여부 확인';
        }
      }

      var lateDays = (s.date && dueDate) ? diffDays(dueDate, s.date) : null;
      if (!flagged && lateDays !== null && lateDays > config.graceDays) {
        r.type = 'delayed'; r.typeLabel = '정산 지연'; r.category = 'anomaly'; r.priority = 3; r.inquiry = true; flagged = true;
        r.delayDays = lateDays;
        r.reason = '정산 예정일(' + dueDate + ')보다 ' + lateDays + '일 늦게 입금(' + s.date + ')';
      }

      if (!flagged) {
        r.type = 'normal'; r.typeLabel = '정상'; r.category = 'normal'; r.priority = 8;
        r.reason = (lateDays !== null && lateDays > 0)
          ? '금액 일치 · 예정일 대비 ' + lateDays + '일 늦게 입금(허용 ' + config.graceDays + '일 이내)'
          : '결제금액 − 수수료 = 정산금액 일치';
      }
      rowsOut.push(r);
    }

    /* 4) 주문내역에 없는 정산 (미확인 정산) */
    for (var k = 0; k < orphans.length; k++) {
      var or = orphans[k];
      rowsOut.push({
        _seq: seq++,
        type: 'orphan', typeLabel: '미확인 정산', category: 'anomaly', priority: 5, inquiry: true,
        orderId: or.orderId, channelRaw: or.channelRaw || '기타', group: groupChannel(or.channelRaw),
        orderDate: null, product: '', statusRaw: '',
        paid: null, rate: null, expectedFee: null, expectedNet: null, dueDate: null,
        settleDate: or.date, settleAmount: or.amount, fee: or.fee, settleCount: 1,
        shortfall: 0, overpaid: or.amount, delayDays: 0, overdueDays: 0,
        reason: '주문내역에 없는 주문번호로 정산 ' + won(or.amount) + ' 입금 — 주문번호 오타 또는 다른 채널·기간 내역 확인',
        _uid: ''
      });
    }

    rowsOut.forEach(function (row, idx) { row._uid = 'r' + idx; });

    /* 5) 요약 집계 */
    var sum = {
      totalOrders: orders.length,
      settlementRowCount: settlementRowCount,
      excludedCount: 0, eligibleCount: 0, normalCount: 0, pendingCount: 0,
      missingCount: 0, missingAmount: 0,
      feeCount: 0, feeExcessCount: 0, feeUnderCount: 0, feeShortfall: 0, feeOverpaid: 0,
      mismatchCount: 0, mismatchShortfall: 0, mismatchOverpaid: 0,
      checkCount: 0, checkShortfall: 0, checkOverpaid: 0,
      delayedCount: 0, duplicateCount: 0, orphanCount: 0, excludedSettledCount: 0,
      anomalyCount: 0, matchRate: 0, byType: {}
    };
    for (var m = 0; m < rowsOut.length; m++) {
      var x = rowsOut[m];
      sum.byType[x.type] = (sum.byType[x.type] || 0) + 1;
      if (x.category === 'excluded') sum.excludedCount += 1;
      if (x.type === 'normal') sum.normalCount += 1;
      if (x.type === 'pending') sum.pendingCount += 1;
      if (x.category === 'missing') { sum.missingCount += 1; sum.missingAmount += x.shortfall || 0; }
      if (x.category === 'fee') {
        sum.feeCount += 1;
        if (x.type === 'fee_excess') sum.feeExcessCount += 1; else sum.feeUnderCount += 1;
        sum.feeShortfall += x.shortfall || 0; sum.feeOverpaid += x.overpaid || 0;
      }
      if (x.category === 'mismatch') {
        sum.mismatchCount += 1; sum.mismatchShortfall += x.shortfall || 0; sum.mismatchOverpaid += x.overpaid || 0;
      }
      if (x.category === 'anomaly') sum.anomalyCount += 1;
      if (x.type === 'delayed' || x.type === 'delayed_unpaid') sum.delayedCount += 1;
      if (x.type === 'duplicate') sum.duplicateCount += 1;
      if (x.type === 'orphan') sum.orphanCount += 1;
      if (x.type === 'excluded_settled') sum.excludedSettledCount += 1;
    }
    sum.eligibleCount = sum.totalOrders - sum.excludedCount;
    sum.checkCount = sum.feeCount + sum.mismatchCount;
    sum.checkShortfall = sum.feeShortfall + sum.mismatchShortfall;
    sum.checkOverpaid = sum.feeOverpaid + sum.mismatchOverpaid;
    sum.matchRate = sum.eligibleCount > 0 ? (sum.normalCount / sum.eligibleCount) * 100 : 0;

    return {
      rows: rowsOut,
      summary: sum,
      config: config,
      source: meta.source || 'upload',
      fileNames: meta.fileNames || { orders: '', settlements: '' },
      mappingModified: !!meta.mappingModified
    };
  }

  /* ─────────────────────────── 문의 초안 문구 ─────────────────────────── */
  function buildInquiry(r, config) {
    var ch = r.channelRaw || '플랫폼';
    var L = [];
    L.push('안녕하세요. ' + ch + ' 정산 내역 확인 요청드립니다.');
    L.push('');
    L.push('· 주문번호: ' + r.orderId);
    if (r.orderDate) L.push('· 주문일: ' + r.orderDate);
    if (r.product) L.push('· 상품: ' + r.product);
    if (r.paid != null) L.push('· 결제금액: ' + won(r.paid));

    if (r.type === 'missing') {
      L.push('· 정산 예정일: ' + (r.dueDate || '-') + ' (주문일 + ' + config.cycleDays + '일 기준)');
      L.push('· 예상 정산금액: ' + won(r.expectedNet) + ' (결제금액 − 기준 수수료 ' + r.rate + '% ' + won(r.expectedFee) + ')');
      L.push('→ 정산 예정일이 ' + (r.overdueDays || 0) + '일 지났으나 정산(입금) 내역이 확인되지 않습니다.');
      L.push('');
      L.push('해당 주문의 정산 일정과 미입금 사유를 확인해 주시기 바랍니다.');
    } else if (r.type === 'delayed_unpaid') {
      L.push('· 정산 예정일: ' + (r.dueDate || '-') + ' (주문일 + ' + config.cycleDays + '일 기준)');
      L.push('· 예상 정산금액: ' + won(r.expectedNet));
      L.push('→ 정산 예정일이 ' + (r.overdueDays || 0) + '일 지났는데 아직 입금되지 않았습니다.');
      L.push('');
      L.push('정산 입금 예정일을 확인해 주시기 바랍니다.');
    } else if (r.type === 'fee_excess') {
      var pct = r.paid > 0 ? (r.fee / r.paid * 100).toFixed(1) : '-';
      L.push('· 정산일: ' + (r.settleDate || '-'));
      L.push('· 정산(입금)금액: ' + won(r.settleAmount));
      L.push('· 차감 수수료: ' + won(r.fee) + ' (결제금액의 ' + pct + '%)');
      L.push('· 기준 수수료율: ' + r.rate + '% → ' + won(r.expectedFee));
      L.push('→ 수수료가 기준보다 ' + won(r.shortfall) + ' 초과 차감되어 정산금액이 ' + won(r.shortfall) + ' 부족합니다.');
      L.push('');
      L.push('해당 주문의 수수료 산정 내역을 확인해 주시고, 초과 차감된 ' + won(r.shortfall) + '의 정산 또는 사유를 회신해 주시기 바랍니다.');
    } else if (r.type === 'fee_under') {
      var pct2 = r.paid > 0 ? (r.fee / r.paid * 100).toFixed(1) : '-';
      L.push('· 정산일: ' + (r.settleDate || '-'));
      L.push('· 정산(입금)금액: ' + won(r.settleAmount));
      L.push('· 차감 수수료: ' + won(r.fee) + ' (결제금액의 ' + pct2 + '%)');
      L.push('· 기준 수수료율: ' + r.rate + '% → ' + won(r.expectedFee));
      L.push('→ 수수료가 기준보다 ' + won(r.overpaid) + ' 적게 차감되어 정산금액이 예상보다 ' + won(r.overpaid) + ' 많습니다.');
      L.push('');
      L.push('수수료 과소 차감 건인지, 추후 차감 예정인지 확인해 주시기 바랍니다.');
    } else if (r.type === 'mismatch') {
      L.push('· 정산일: ' + (r.settleDate || '-'));
      L.push('· 정산(입금)금액: ' + won(r.settleAmount));
      if (r.fee != null) L.push('· 차감 수수료: ' + won(r.fee));
      L.push('· 예상 정산금액: ' + won(r.expectedNet) + ' (결제금액 − 수수료)');
      if (r.shortfall > 0) {
        L.push('→ 정산금액이 예상보다 ' + won(r.shortfall) + ' 적게 입금되었습니다.');
        L.push('');
        L.push('누락된 금액(' + won(r.shortfall) + ')의 내역을 확인해 주시고, 추가 정산 여부를 회신해 주시기 바랍니다.');
      } else {
        L.push('→ 정산금액이 예상보다 ' + won(r.overpaid) + ' 많게 입금되었습니다.');
        L.push('');
        L.push('다른 주문과 합산 정산된 건인지 확인 부탁드립니다.');
      }
    } else if (r.type === 'delayed') {
      L.push('· 정산 예정일: ' + (r.dueDate || '-') + ' (주문일 + ' + config.cycleDays + '일 기준)');
      L.push('· 실제 입금일: ' + (r.settleDate || '-') + ' (' + r.delayDays + '일 지연)');
      L.push('· 정산(입금)금액: ' + won(r.settleAmount));
      L.push('→ 정산이 예정일보다 ' + r.delayDays + '일 늦게 입금되었습니다.');
      L.push('');
      L.push('지연 사유와 향후 정산 일정을 확인해 주시기 바랍니다.');
    } else if (r.type === 'duplicate') {
      L.push('· 정산일: ' + (r.settleDate || '-'));
      L.push('· 정산(입금)금액: ' + won(r.settleAmount) + ' (동일 주문 ' + r.settleCount + '건 합계)');
      L.push('→ 동일 주문번호로 정산이 ' + r.settleCount + '건 중복 입금된 것으로 보입니다.');
      L.push('');
      L.push('중복 지급 여부를 확인해 주시고, 과다 지급분(' + won(r.overpaid) + ') 처리 방법을 회신해 주시기 바랍니다.');
    } else if (r.type === 'orphan') {
      L.push('· 정산일: ' + (r.settleDate || '-'));
      L.push('· 정산(입금)금액: ' + won(r.settleAmount));
      if (r.fee != null) L.push('· 차감 수수료: ' + won(r.fee));
      L.push('→ 주문내역에 없는 주문번호로 정산이 입금되었습니다.');
      L.push('');
      L.push('주문번호 오기 또는 다른 채널·기간의 정산인지 확인 부탁드립니다.');
    } else if (r.type === 'excluded_settled') {
      L.push('· 주문상태: ' + (r.statusRaw || '취소'));
      L.push('· 정산일: ' + (r.settleDate || '-'));
      L.push('· 정산(입금)금액: ' + won(r.settleAmount));
      L.push('→ 취소·환불된 주문인데 정산이 입금되었습니다.');
      L.push('');
      L.push('환수 대상 여부와 처리 방법을 확인해 주시기 바랍니다.');
    }

    L.push('');
    L.push('확인 후 회신 부탁드립니다. 감사합니다.');
    return L.join('\n');
  }

  /* ─────────────────────────── 리포트 생성 ─────────────────────────── */
  var REPORT_HEADER = ['유형', '주문번호', '채널', '주문일', '상품명', '주문상태', '결제금액', '기준수수료', '실제수수료', '정산일', '정산금액', '예상정산액', '부족액', '과다액', '사유', '문의문구'];

  function reportRows(res) {
    var rows = res.rows.slice().sort(function (a, b) { return (a.priority - b.priority) || (a._seq - b._seq); });
    return rows.map(function (r) {
      return [
        r.typeLabel, r.orderId, r.channelRaw, r.orderDate || '', r.product || '', r.statusRaw || '',
        r.paid == null ? '' : r.paid,
        r.expectedFee == null ? '' : r.expectedFee,
        r.fee == null ? '' : r.fee,
        r.settleDate || '',
        r.settleAmount == null ? '' : r.settleAmount,
        r.expectedNet == null ? '' : r.expectedNet,
        r.shortfall || '', r.overpaid || '', r.reason || '', r.inquiry ? 'Y' : ''
      ];
    });
  }

  function buildReportWorkbook(res) {
    var s = res.summary, cfg = res.config;
    var srcText = res.source === 'sample' ? '내장 샘플 데이터 (가상)' : ('업로드 파일: ' + res.fileNames.orders + ' / ' + res.fileNames.settlements);
    var rateText = RATE_KEYS.map(function (k) { return k + ' ' + cfg.rates[k] + '%'; }).join(' · ');
    var sumAoa = [
      ['정산 누락 1분 판독기 — 판독 리포트'],
      ['생성 시각', new Date().toLocaleString('ko-KR')],
      ['판독 기준일', cfg.asOf || '-'],
      ['데이터 출처', srcText],
      [],
      ['구분', '건수', '금액(원)', '비고'],
      ['총 주문건수', s.totalOrders, '', '정산 대상 ' + s.eligibleCount + '건 · 정산 제외(취소/환불) ' + s.excludedCount + '건'],
      ['정상 일치', s.normalCount, '', '정상 일치율 ' + s.matchRate.toFixed(1) + '% (정상 ÷ 정산 대상)'],
      ['정산 누락(의심)', s.missingCount, s.missingAmount, '미지급 추정액 = 결제금액 − 기준 수수료'],
      ['수수료 초과', s.feeExcessCount, s.feeShortfall, '실제 차감 수수료 > 기준 수수료'],
      ['수수료 과소', s.feeUnderCount, s.feeOverpaid, '실제 차감 수수료 < 기준 수수료 (과다 정산 가능)'],
      ['금액 불일치', s.mismatchCount, s.mismatchShortfall, '정산금액 ≠ 결제금액 − 수수료 (부족액 기준)'],
      ['정산 지연', s.delayedCount, '', '예정일 대비 지연 입금 또는 미입금(경과일 < 누락 기준)'],
      ['중복 정산', s.duplicateCount, '', '동일 주문번호에 정산 2건 이상'],
      ['미확인 정산', s.orphanCount, '', '주문내역에 없는 주문번호로 입금'],
      ['제외주문 정산', s.excludedSettledCount, '', '취소·환불 주문인데 정산이 확인된 건'],
      ['정산 대기', s.pendingCount, '', '정산 예정일 이전'],
      ['정산 내역 행 수', s.settlementRowCount, '', '정산 파일에서 읽은 유효 행 수'],
      [],
      ['판독 기준', '값'],
      ['정산 주기 (주문일 + N일)', cfg.cycleDays],
      ['지연 허용 (예정일 경과 N일 초과 시 지연)', cfg.graceDays],
      ['누락 판정 (미입금 경과 N일 이상)', cfg.missingAfterDays],
      ['기준 수수료율', rateText],
      [],
      ['고지', '데모/참고용입니다. 최종 정산 확인은 각 플랫폼 원장 기준으로 확인하세요.']
    ];
    var ws1 = XLSX.utils.aoa_to_sheet(sumAoa);
    ws1['!cols'] = [{ wch: 38 }, { wch: 12 }, { wch: 14 }, { wch: 66 }];

    var ws2 = XLSX.utils.aoa_to_sheet([REPORT_HEADER].concat(reportRows(res)));
    ws2['!cols'] = [{ wch: 12 }, { wch: 20 }, { wch: 12 }, { wch: 12 }, { wch: 26 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 70 }, { wch: 10 }];

    var inq = [['주문번호', '유형', '채널', '문의 문구']];
    for (var i = 0; i < res.rows.length; i++) {
      var r = res.rows[i];
      if (r.inquiry) inq.push([r.orderId, r.typeLabel, r.channelRaw, buildInquiry(r, cfg)]);
    }
    var ws3 = XLSX.utils.aoa_to_sheet(inq);
    ws3['!cols'] = [{ wch: 20 }, { wch: 14 }, { wch: 12 }, { wch: 100 }];

    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws1, '요약');
    XLSX.utils.book_append_sheet(wb, ws2, '판독결과');
    XLSX.utils.book_append_sheet(wb, ws3, '문의문구');
    return wb;
  }

  function csvCell(v) {
    var s = v == null ? '' : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function buildCsv(res) {
    var lines = [REPORT_HEADER].concat(reportRows(res)).map(function (row) {
      return row.map(csvCell).join(',');
    });
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  /* ─────────────────────────── DOM 렌더링 ─────────────────────────── */
  function $(id) { return document.getElementById(id); }

  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  function showNotice(msg, type) {
    var el = $('notice');
    if (!el) return;
    el.textContent = msg;
    el.className = 'notice' + (type === 'error' ? ' error' : '');
    el.hidden = false;
  }
  function hideNotice() {
    var el = $('notice');
    if (el) el.hidden = true;
  }

  function renderDropzone(kind) {
    var dz = $(kind === 'orders' ? 'dzOrders' : 'dzSettlements');
    if (!dz) return;
    var empty = dz.querySelector('.dz-empty');
    var loaded = dz.querySelector('.dz-loaded');
    var st = state[kind];
    if (!st) {
      empty.hidden = false; loaded.hidden = true;
      dz.classList.remove('loaded');
      return;
    }
    empty.hidden = true; loaded.hidden = false;
    dz.classList.add('loaded');
    var ext = (st.fileName.split('.').pop() || '').toUpperCase().slice(0, 4);
    var meta = st.rows.length + '행 · ' + st.headers.length + '개 컬럼 · 헤더 ' + (st.headerRowIndex + 1) + '행 자동 인식' + (st.sheetNames.length > 1 ? ' · 시트 ' + st.sheetName : '');
    loaded.innerHTML =
      '<div class="dz-file">' +
        '<span class="dz-file-icon">' + esc(ext) + '</span>' +
        '<div style="min-width:0"><div class="dz-file-name">' + esc(st.fileName) + '</div><div class="dz-file-meta">' + esc(meta) + '</div></div>' +
      '</div>' +
      '<div class="dz-file-actions">' +
        '<button type="button" class="btn btn-outline btn-sm" data-act="pick">다른 파일 선택</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" data-act="clear">제거</button>' +
      '</div>';
  }

  function mappingCardHtml(kind) {
    var st = state[kind];
    var roles = kind === 'orders' ? ORDER_ROLES : STL_ROLES;
    var title = kind === 'orders' ? '주문내역 컬럼 매핑' : '정산내역 컬럼 매핑';
    var h = '<div class="map-card-head"><span class="map-card-title">' + title + '</span><span class="map-card-file" title="' + esc(st.fileName) + '">' + esc(st.fileName) + '</span></div>';
    if (st.sheetNames.length > 1) {
      h += '<div class="map-sheet"><span>시트</span><select data-kind="' + kind + '" data-role="__sheet">' +
        st.sheetNames.map(function (n) { return '<option' + (n === st.sheetName ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('') +
        '</select></div>';
    }
    h += '<div class="map-rows">';
    for (var i = 0; i < roles.length; i++) {
      var role = roles[i];
      var cur = st.mapping[role.key] != null ? st.mapping[role.key] : -1;
      var opts = '<option value="-1"' + (cur < 0 ? ' selected' : '') + '>— 사용 안 함 —</option>';
      for (var c = 0; c < st.headers.length; c++) {
        opts += '<option value="' + c + '"' + (cur === c ? ' selected' : '') + '>' + esc(st.headers[c]) + '</option>';
      }
      h += '<div class="map-row"><label for="map_' + kind + '_' + role.key + '">' + esc(role.label) + ' ' +
        (role.required ? '<span class="req">*</span>' : '<span class="opt">(선택)</span>') + '</label>' +
        '<select id="map_' + kind + '_' + role.key + '" data-kind="' + kind + '" data-role="' + role.key + '" class="' +
        (cur < 0 ? 'unset ' : '') + (role.required && cur < 0 ? 'missing-req' : '') + '">' + opts + '</select></div>';
    }
    h += '</div>';
    return h;
  }

  function renderMapping() {
    var area = $('mappingArea');
    if (!area) return;
    if (!state.orders || !state.settlements) { area.hidden = true; return; }
    area.hidden = false;
    $('mapOrders').innerHTML = mappingCardHtml('orders');
    $('mapSettlements').innerHTML = mappingCardHtml('settlements');
  }

  function renderConfig() {
    var c = state.config;
    if ($('cfgAsOf')) $('cfgAsOf').value = c.asOf || '';
    if ($('cfgCycle')) $('cfgCycle').value = c.cycleDays;
    if ($('cfgGrace')) $('cfgGrace').value = c.graceDays;
    if ($('cfgMissing')) $('cfgMissing').value = c.missingAfterDays;
    var rg = $('rateGrid');
    if (rg) {
      rg.innerHTML = RATE_KEYS.map(function (k) {
        return '<label class="rate-item"><span>' + esc(k) + '</span><input type="number" min="0" max="50" step="0.1" data-rate-key="' + esc(k) + '" value="' + Number(c.rates[k]) + '" aria-label="' + esc(k) + ' 기준 수수료율"><em>%</em></label>';
      }).join('');
    }
    renderConfigSummary();
  }

  function renderConfigSummary() {
    var c = state.config;
    var el = $('cfgSummary');
    if (!el) return;
    el.textContent = '기준일 ' + (c.asOf || '-') + ' · 주기 ' + c.cycleDays + '일 · 지연 허용 ' + c.graceDays + '일 · 누락 ' + c.missingAfterDays + '일↑ · ' +
      RATE_KEYS.map(function (k) { return k + ' ' + c.rates[k] + '%'; }).join(' / ');
  }

  function renderResult() {
    var res = state.result;
    var has = !!res;
    $('emptyState').hidden = has;
    $('resultBody').hidden = !has;
    $('btnXlsx').disabled = !has;
    $('btnCsv').disabled = !has;
    var metaEl = $('resultMeta');
    if (!has) {
      metaEl.textContent = '아직 판독한 데이터가 없습니다.';
      return;
    }
    var s = res.summary, cfg = res.config;
    var srcLabel = res.source === 'sample' ? '내장 샘플(가상)' : ('업로드: ' + res.fileNames.orders + ' + ' + res.fileNames.settlements);
    metaEl.textContent = srcLabel + ' · 기준일 ' + (cfg.asOf || '-') + ' · 주문 ' + s.totalOrders + '건 / 정산 ' + s.settlementRowCount + '행 · ' +
      (res.mappingModified ? '컬럼 매핑 수동 수정됨' : '컬럼 자동 매핑');

    $('kpiTotal').textContent = s.totalOrders + '건';
    $('kpiTotalSub').textContent = '정산 대상 ' + s.eligibleCount + '건 · 취소/환불 제외 ' + s.excludedCount + '건';

    $('kpiMissing').textContent = s.missingCount + '건';
    $('kpiMissingAmt').textContent = won(s.missingAmount);
    $('kpiMissingSub').textContent = '미지급 추정액 (결제금액 − 기준 수수료)';

    $('kpiCheck').textContent = s.checkCount + '건';
    $('kpiCheckAmt').textContent = '부족액 ' + won(s.checkShortfall) + (s.checkOverpaid > 0 ? ' · 과다 ' + won(s.checkOverpaid) : '');
    var checkSub = '수수료 오차 ' + s.feeCount + '건 ' + won(s.feeShortfall) + ' · 금액 불일치 ' + s.mismatchCount + '건 ' + won(s.mismatchShortfall);
    if (s.anomalyCount > 0) checkSub += ' · 지연·중복 등 ' + s.anomalyCount + '건';
    $('kpiCheckSub').textContent = checkSub;

    $('kpiRate').textContent = s.matchRate.toFixed(1) + '%';
    $('kpiRateSub').textContent = '정상 ' + s.normalCount + '건 / 정산 대상 ' + s.eligibleCount + '건' + (s.pendingCount > 0 ? ' · 정산 대기 ' + s.pendingCount + '건' : '');

    renderTabs();
    renderTableHead();
    renderTable();
  }

  function tabCount(res, key) {
    var f = TAB_FILTERS[key];
    var n = 0;
    for (var i = 0; i < res.rows.length; i++) if (f(res.rows[i])) n += 1;
    return n;
  }

  function renderTabs() {
    var res = state.result;
    var html = '';
    for (var i = 0; i < TAB_DEFS.length; i++) {
      var t = TAB_DEFS[i];
      var n = tabCount(res, t.key);
      var cls = 'tab' + (state.tab === t.key ? ' active' : '') + (t.alert && n > 0 ? ' tab-alert' : '');
      html += '<button type="button" role="tab" aria-selected="' + (state.tab === t.key) + '" class="' + cls + '" data-tab="' + t.key + '"><span>' + esc(t.label) + '</span><span class="count">' + n + '</span></button>';
    }
    $('tabs').innerHTML = html;
  }

  function renderTableHead() {
    var colHtml = '';
    for (var c = 0; c < COLUMNS.length; c++) colHtml += '<col style="width:' + COLUMNS[c].width + 'px">';
    if ($('tableCols')) $('tableCols').innerHTML = colHtml;
    var html = '';
    for (var i = 0; i < COLUMNS.length; i++) {
      var col = COLUMNS[i];
      var sortable = col.sortable !== false;
      var isActive = sortable && state.sort.key === col.key;
      var cls = (col.num ? 'num ' : '') + (sortable ? 'sortable ' : '') + (isActive ? 'active-sort' : '');
      var arrow = isActive ? '<span class="arrow">' + (state.sort.dir === 'asc' ? '▲' : '▼') + '</span>' : '';
      html += '<th class="' + cls.trim() + '"' + (sortable ? ' data-sort="' + col.key + '"' : '') + '>' + esc(col.label) + arrow + '</th>';
    }
    $('tableHead').innerHTML = html;
  }

  function sortValue(r, key) {
    switch (key) {
      case 'priority': return r.priority;
      case 'orderId': return r.orderId || '';
      case 'channelRaw': return r.channelRaw || '';
      case 'orderDate': return r.orderDate || '0000-00-00';
      case 'paid': return r.paid == null ? -1 : r.paid;
      case 'settleAmount': return r.settleAmount == null ? -1 : r.settleAmount;
      case 'fee': return r.fee == null ? -1 : r.fee;
      case 'diff': return (r.shortfall || 0) - (r.overpaid || 0);
      case 'settleDate': return r.settleDate || '0000-00-00';
      case 'reason': return r.reason || '';
    }
    return 0;
  }

  function compareRows(a, b, sort) {
    var va = sortValue(a, sort.key), vb = sortValue(b, sort.key);
    var c;
    if (typeof va === 'number' && typeof vb === 'number') c = va - vb;
    else c = String(va).localeCompare(String(vb), 'ko');
    if (sort.dir === 'desc') c = -c;
    if (c !== 0) return c;
    return a._seq - b._seq;
  }

  function getVisibleRows() {
    var res = state.result;
    if (!res) return [];
    var f = TAB_FILTERS[state.tab] || TAB_FILTERS.all;
    var q = state.search.trim().toLowerCase();
    var out = [];
    for (var i = 0; i < res.rows.length; i++) {
      var r = res.rows[i];
      if (!f(r)) continue;
      if (q) {
        var hay = [r.orderId, r.channelRaw, r.product, r.typeLabel, r.reason, r.statusRaw].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) continue;
      }
      out.push(r);
    }
    out.sort(function (a, b) { return compareRows(a, b, state.sort); });
    return out;
  }

  function rowHtml(r) {
    var trClass = '';
    if (r.type === 'missing' || r.type === 'delayed_unpaid') trClass = 'row-missing';
    else if (r.category === 'anomaly' || r.category === 'fee' || r.category === 'mismatch') trClass = 'row-anomaly';
    else if (r.type === 'excluded') trClass = 'row-excluded';

    var badge = '<span class="badge ' + (BADGE_CLASS[r.type] || 'badge-excluded') + '">' + esc(r.typeLabel) + '</span>';
    var idCell = '<div class="cell-id">' + esc(r.orderId) + '</div>' + (r.product ? '<div class="cell-sub">' + esc(r.product) + '</div>' : '');
    var chCell = esc(r.channelRaw || '—');
    var odCell = r.orderDate ? '<span class="nowrap">' + esc(r.orderDate) + '</span>' : '<span class="muted">—</span>';
    var paidCell = r.paid != null ? fmtNum(r.paid) : '<span class="muted">—</span>';

    var stlCell;
    if (r.settleAmount != null) {
      stlCell = fmtNum(r.settleAmount) + (r.settleCount > 1 ? '<div class="cell-sub">' + r.settleCount + '건 합계</div>' : '');
    } else if (r.type === 'missing' || r.type === 'delayed_unpaid') {
      stlCell = '<span class="muted">미입금</span><div class="cell-sub">예상 ' + fmtNum(r.expectedNet) + '</div>';
    } else if (r.type === 'pending') {
      stlCell = '<span class="muted">미입금(대기)</span>';
    } else {
      stlCell = '<span class="muted">—</span>';
    }

    var feeCell = '<span class="muted">—</span>';
    if (r.type === 'orphan') {
      feeCell = r.fee != null ? fmtNum(r.fee) : '<span class="muted">—</span>';
    } else if (r.type !== 'excluded' && r.type !== 'pending') {
      if (r.fee != null) {
        feeCell = fmtNum(r.fee);
        if (r.expectedFee != null && r.fee !== r.expectedFee) feeCell += '<div class="cell-sub">기준 ' + fmtNum(r.expectedFee) + '</div>';
      } else if (r.expectedFee != null && r.paid != null && r.settleCount === 1) {
        feeCell = '<span class="muted">—</span><div class="cell-sub">기준 ' + fmtNum(r.expectedFee) + '</div>';
      }
    }

    var diffCell;
    if (r.shortfall > 0) diffCell = '<span class="neg">부족 ' + fmtNum(r.shortfall) + '</span>';
    else if (r.overpaid > 0) diffCell = '<span class="over">과다 ' + fmtNum(r.overpaid) + '</span>';
    else diffCell = '<span class="muted">—</span>';

    var sdCell;
    if (r.settleDate) {
      sdCell = '<span class="nowrap">' + esc(r.settleDate) + '</span>';
      if (r.dueDate && r.type === 'delayed') sdCell += '<div class="cell-sub nowrap">예정 ' + esc(r.dueDate) + '</div>';
    } else if (r.dueDate) {
      sdCell = '<span class="muted">—</span><div class="cell-sub nowrap">예정 ' + esc(r.dueDate) + '</div>' +
        (r.overdueDays > 0 ? '<div class="cell-sub nowrap">' + r.overdueDays + '일 경과</div>' : '');
    } else {
      sdCell = '<span class="muted">—</span>';
    }

    var reasonCell = '<div class="cell-reason">' + esc(r.reason) + '</div>';
    var actionCell = r.inquiry
      ? '<button type="button" class="btn-inquiry" data-uid="' + esc(r._uid) + '">문의 문구</button>'
      : '<span class="muted">—</span>';

    return '<tr class="' + trClass + '" data-uid="' + esc(r._uid) + '">' +
      '<td>' + badge + '</td>' +
      '<td>' + idCell + '</td>' +
      '<td class="nowrap">' + chCell + '</td>' +
      '<td>' + odCell + '</td>' +
      '<td class="num">' + paidCell + '</td>' +
      '<td class="num">' + stlCell + '</td>' +
      '<td class="num">' + feeCell + '</td>' +
      '<td class="num">' + diffCell + '</td>' +
      '<td>' + sdCell + '</td>' +
      '<td>' + reasonCell + '</td>' +
      '<td>' + actionCell + '</td>' +
      '</tr>';
  }

  function renderTable() {
    var res = state.result;
    if (!res) return;
    var rows = getVisibleRows();
    var html = '';
    if (!rows.length) {
      html = '<tr><td colspan="' + COLUMNS.length + '" style="text-align:center;padding:34px 12px;color:#94a3b8">조건에 맞는 판독 결과가 없습니다.</td></tr>';
    } else {
      for (var i = 0; i < rows.length; i++) html += rowHtml(rows[i]);
    }
    $('tableBody').innerHTML = html;
    var tabLabel = '';
    for (var t = 0; t < TAB_DEFS.length; t++) if (TAB_DEFS[t].key === state.tab) tabLabel = TAB_DEFS[t].label;
    var info = '표시 ' + rows.length + '건 / 전체 ' + res.rows.length + '건';
    if (state.tab !== 'all') info += ' · [' + tabLabel + '] 필터';
    if (state.search.trim()) info += ' · 검색어 "' + state.search.trim() + '"';
    $('tableFootInfo').textContent = info;
  }

  /* ─────────────────────────── 상호작용: 파일/샘플/설정 ─────────────────────────── */
  function decodeText(buf) {
    var bytes = new Uint8Array(buf);
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      return new TextDecoder('utf-8').decode(bytes.subarray(3));
    }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) {
      try { return new TextDecoder('euc-kr').decode(bytes); }
      catch (e2) { return new TextDecoder('utf-8').decode(bytes); }
    }
  }

  function resetConfigForUpload() {
    state.config = { asOf: todayIso(), cycleDays: 7, graceDays: 7, missingAfterDays: 15, rates: Object.assign({}, DEFAULT_RATES) };
  }

  function applySheet(kind, wb, fileName, sheetName) {
    var rows2d = sheetToRows(wb.Sheets[sheetName]);
    var t = detectTable(rows2d, kind);
    var mapping = guessMapping(t.headers, kind);
    state[kind] = {
      fileName: fileName, wb: wb, sheetNames: wb.SheetNames.slice(), sheetName: sheetName,
      headers: t.headers, rows: t.rows, headerRowIndex: t.headerRowIndex, mapping: mapping
    };
  }

  function handleFile(kind, file) {
    if (!file) return;
    var name = file.name || '';
    if (!/\.(csv|xlsx|xls|txt)$/i.test(name)) { showNotice('CSV · XLSX · XLS 파일만 지원합니다. (' + name + ')', 'error'); return; }
    if (file.size > 30 * 1024 * 1024) { showNotice('파일이 너무 큽니다(최대 30MB).', 'error'); return; }
    if (typeof XLSX === 'undefined') { showNotice('엑셀 파서를 불러오지 못했습니다. vendor/xlsx.full.min.js 파일을 확인해 주세요.', 'error'); return; }
    var reader = new FileReader();
    reader.onerror = function () { showNotice('파일을 읽지 못했습니다: ' + name, 'error'); };
    reader.onload = function () {
      try {
        var buf = reader.result;
        var wb;
        if (/\.(csv|txt)$/i.test(name)) {
          wb = XLSX.read(decodeText(buf), { type: 'string' });
        } else {
          wb = XLSX.read(new Uint8Array(buf), { type: 'array' });
        }
        if (!wb.SheetNames || !wb.SheetNames.length) throw new Error('시트를 찾지 못했습니다');
        if (state.source !== 'upload') { resetConfigForUpload(); state.source = 'upload'; }
        var sheetName = pickBestSheet(wb, kind);
        applySheet(kind, wb, name, sheetName);
        if (!state[kind].rows.length) {
          showNotice('\'' + name + '\' 에서 데이터 행을 찾지 못했습니다. 헤더 행과 컬럼 구성을 확인해 주세요.', 'error');
        }
        renderDropzone(kind);
        renderMapping();
        renderConfig();
        afterDataChange();
      } catch (err) {
        console.error(err);
        showNotice('파일을 해석하지 못했습니다: ' + name + ' — ' + (err && err.message ? err.message : '형식 오류'), 'error');
        renderDropzone(kind);
      }
    };
    reader.readAsArrayBuffer(file);
  }

  function clearKind(kind) {
    state[kind] = null;
    renderDropzone(kind);
    renderMapping();
    afterDataChange();
  }

  function afterDataChange() {
    if (state.orders && state.settlements) {
      hideNotice();
      runAnalysis();
    } else {
      state.result = null;
      renderResult();
      if (state.orders || state.settlements) {
        showNotice('\'' + (state.orders ? '정산내역' : '주문내역') + '\' 파일도 올려 주세요. 두 파일이 모두 준비되면 자동으로 대조를 시작합니다.', 'info');
      } else {
        hideNotice();
      }
    }
  }

  function loadSample() {
    var S = window.SAMPLE_DATA;
    if (!S) { showNotice('샘플 데이터를 불러오지 못했습니다.', 'error'); return; }
    state.source = 'sample';
    state.config = {
      asOf: S.asOf, cycleDays: S.cycleDays, graceDays: S.graceDays, missingAfterDays: S.missingAfterDays,
      rates: Object.assign({}, DEFAULT_RATES, S.rates)
    };
    var oh = S.orders.headers.slice();
    var sh = S.settlements.headers.slice();
    state.orders = {
      fileName: S.orders.fileName, wb: null, sheetNames: ['샘플'], sheetName: '샘플',
      headers: oh, rows: S.orders.rows.map(function (r) { return r.slice(); }), headerRowIndex: 0,
      mapping: guessMapping(oh, 'orders')
    };
    state.settlements = {
      fileName: S.settlements.fileName, wb: null, sheetNames: ['샘플'], sheetName: '샘플',
      headers: sh, rows: S.settlements.rows.map(function (r) { return r.slice(); }), headerRowIndex: 0,
      mapping: guessMapping(sh, 'settlements')
    };
    state.tab = 'all';
    state.search = '';
    if ($('searchInput')) $('searchInput').value = '';
    renderDropzone('orders');
    renderDropzone('settlements');
    renderMapping();
    renderConfig();
    hideNotice();
    runAnalysis();
    toast('가상 샘플(주문 ' + S.orders.rows.length + '건 · 정산 ' + S.settlements.rows.length + '행)로 판독을 완료했습니다.');
    var target = $('result');
    if (target && target.scrollIntoView) {
      setTimeout(function () { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 80);
    }
  }

  function validateMapping() {
    var om = state.orders.mapping, sm = state.settlements.mapping;
    if (om.orderId < 0 || om.paid < 0) return '주문내역의 필수 컬럼(주문번호 · 결제금액)을 선택해 주세요.';
    if (sm.orderId < 0 || sm.settleAmount < 0) return '정산내역의 필수 컬럼(주문번호 · 정산 금액)을 선택해 주세요.';
    return '';
  }

  function sameMapping(a, b) {
    var keys = Object.keys(b);
    for (var i = 0; i < keys.length; i++) if ((a[keys[i]] == null ? -1 : a[keys[i]]) !== b[keys[i]]) return false;
    return true;
  }

  function runAnalysis() {
    if (!state.orders || !state.settlements) return;
    var err = validateMapping();
    if (err) {
      showNotice(err, 'error');
      state.result = null;
      renderResult();
      return;
    }
    hideNotice();
    var modified = false;
    if (state.source === 'upload') {
      var autoO = guessMapping(state.orders.headers, 'orders');
      var autoS = guessMapping(state.settlements.headers, 'settlements');
      modified = !sameMapping(state.orders.mapping, autoO) || !sameMapping(state.settlements.mapping, autoS);
    }
    var res = analyze(state.orders, state.settlements, state.config, {
      source: state.source || 'upload',
      fileNames: { orders: state.orders.fileName, settlements: state.settlements.fileName },
      mappingModified: modified
    });
    state.result = res;
    if (!TAB_FILTERS[state.tab]) state.tab = 'all';
    renderConfigSummary();
    renderResult();
    if (res.summary.totalOrders === 0) {
      showNotice('주문내역에서 유효한 주문을 찾지 못했습니다. 주문번호 · 결제금액 컬럼 매핑을 확인해 주세요.', 'error');
    } else if (res.summary.settlementRowCount === 0) {
      showNotice('정산내역에서 유효한 정산 행을 찾지 못했습니다. 주문번호 · 정산금액 컬럼 매핑을 확인해 주세요.', 'error');
    }
  }

  function exportXlsx() {
    if (!state.result) return;
    try {
      var wb = buildReportWorkbook(state.result);
      XLSX.writeFile(wb, '판독결과_리포트.xlsx');
      toast('판독결과_리포트.xlsx 다운로드를 시작했습니다.');
    } catch (e) {
      console.error(e);
      toast('엑셀 리포트를 만들지 못했습니다.');
    }
  }

  function exportCsv() {
    if (!state.result) return;
    var csv = buildCsv(state.result);
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = '판독결과_리포트.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2500);
    toast('판독결과_리포트.csv 다운로드를 시작했습니다.');
  }

  /* ─────────────────────────── 문의 모달 ─────────────────────────── */
  function findRowByUid(uid) {
    if (!state.result) return null;
    for (var i = 0; i < state.result.rows.length; i++) if (state.result.rows[i]._uid === uid) return state.result.rows[i];
    return null;
  }

  function openInquiry(row) {
    if (!row) return;
    state.inquiryRow = row;
    $('inquiryTitle').textContent = '[' + row.typeLabel + '] ' + row.orderId + (row.channelRaw ? ' · ' + row.channelRaw : '');
    $('inquiryText').value = buildInquiry(row, state.result.config);
    $('inquiryModal').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeInquiry() {
    $('inquiryModal').hidden = true;
    document.body.style.overflow = '';
    state.inquiryRow = null;
  }

  function copyInquiry() {
    var ta = $('inquiryText');
    var text = ta.value;
    function fallback() {
      try {
        ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
        var ok = document.execCommand('copy');
        if (window.getSelection) window.getSelection().removeAllRanges();
        if (ok) toast('문의 문구가 클립보드에 복사되었습니다.'); else toast('복사에 실패했습니다. 텍스트를 직접 선택해 복사해 주세요.');
      } catch (e) {
        toast('복사에 실패했습니다. 텍스트를 직접 선택해 복사해 주세요.');
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('문의 문구가 클립보드에 복사되었습니다.');
      }).catch(fallback);
    } else {
      fallback();
    }
  }

  /* ─────────────────────────── 이벤트 연결 ─────────────────────────── */
  function setupDropzone(kind) {
    var dz = $(kind === 'orders' ? 'dzOrders' : 'dzSettlements');
    var input = $(kind === 'orders' ? 'fileOrders' : 'fileSettlements');
    if (!dz || !input) return;
    dz.addEventListener('click', function (e) {
      if (e.target === input || (e.target.closest && e.target.closest('input[type="file"]'))) return;
      var btn = e.target.closest ? e.target.closest('button[data-act]') : null;
      if (btn) {
        e.stopPropagation();
        if (btn.dataset.act === 'pick') input.click();
        else if (btn.dataset.act === 'clear') clearKind(kind);
        return;
      }
      input.click();
    });
    dz.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
    });
    ['dragenter', 'dragover'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); dz.classList.add('dragover'); });
    });
    ['dragleave', 'dragend'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); dz.classList.remove('dragover'); });
    });
    dz.addEventListener('drop', function (e) {
      e.preventDefault(); e.stopPropagation();
      dz.classList.remove('dragover');
      var files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) handleFile(kind, files[0]);
    });
    input.addEventListener('change', function () {
      var f = input.files && input.files[0];
      input.value = '';
      if (f) handleFile(kind, f);
    });
  }

  function bindEvents() {
    $('btnSample').addEventListener('click', loadSample);
    $('btnSampleSmall').addEventListener('click', loadSample);
    $('btnSampleEmpty').addEventListener('click', loadSample);
    setupDropzone('orders');
    setupDropzone('settlements');

    $('mappingArea').addEventListener('change', function (e) {
      var sel = e.target;
      if (!sel || sel.tagName !== 'SELECT') return;
      var kind = sel.dataset.kind;
      var role = sel.dataset.role;
      if (!kind || !state[kind]) return;
      if (role === '__sheet') {
        var st = state[kind];
        if (st.wb) {
          applySheet(kind, st.wb, st.fileName, sel.value);
          renderDropzone(kind);
          renderMapping();
          runAnalysis();
        }
        return;
      }
      state[kind].mapping[role] = Number(sel.value);
      sel.classList.toggle('unset', Number(sel.value) < 0);
      sel.classList.remove('missing-req');
      runAnalysis();
    });

    $('cfgAsOf').addEventListener('change', function () {
      var v = toIso($('cfgAsOf').value) || '';
      state.config.asOf = v;
      runAnalysis();
    });
    $('cfgCycle').addEventListener('change', function () {
      var v = Number($('cfgCycle').value);
      if (isFinite(v) && v >= 0) state.config.cycleDays = Math.round(v);
      renderConfigSummary(); runAnalysis();
    });
    $('cfgGrace').addEventListener('change', function () {
      var v = Number($('cfgGrace').value);
      if (isFinite(v) && v >= 0) state.config.graceDays = Math.round(v);
      renderConfigSummary(); runAnalysis();
    });
    $('cfgMissing').addEventListener('change', function () {
      var v = Number($('cfgMissing').value);
      if (isFinite(v) && v >= 1) state.config.missingAfterDays = Math.round(v);
      renderConfigSummary(); runAnalysis();
    });
    $('rateGrid').addEventListener('input', function (e) {
      var inp = e.target;
      if (!inp || !inp.dataset || !inp.dataset.rateKey) return;
      var v = Number(inp.value);
      if (isFinite(v) && v >= 0) { state.config.rates[inp.dataset.rateKey] = v; renderConfigSummary(); runAnalysis(); }
    });

    $('tabs').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-tab]') : null;
      if (!btn) return;
      state.tab = btn.dataset.tab;
      renderTabs();
      renderTable();
    });
    $('searchInput').addEventListener('input', debounce(function () {
      state.search = $('searchInput').value || '';
      renderTable();
    }, 100));

    $('tableHead').addEventListener('click', function (e) {
      var th = e.target.closest ? e.target.closest('th[data-sort]') : null;
      if (!th) return;
      var key = th.dataset.sort;
      if (state.sort.key === key) state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
      else {
        var numKey = false;
        for (var i = 0; i < COLUMNS.length; i++) if (COLUMNS[i].key === key) numKey = !!COLUMNS[i].num;
        state.sort = { key: key, dir: (numKey || key === 'priority') ? 'desc' : 'asc' };
        if (key === 'priority') state.sort.dir = 'asc';
      }
      renderTableHead();
      renderTable();
    });

    $('tableBody').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('button.btn-inquiry') : null;
      if (!btn) return;
      var row = findRowByUid(btn.dataset.uid);
      if (row) openInquiry(row);
    });

    $('btnXlsx').addEventListener('click', exportXlsx);
    $('btnCsv').addEventListener('click', exportCsv);

    $('btnInquiryCopy').addEventListener('click', copyInquiry);
    $('btnInquiryClose').addEventListener('click', closeInquiry);
    $('inquiryModal').addEventListener('click', function (e) {
      if (e.target && e.target.dataset && e.target.dataset.close) closeInquiry();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('inquiryModal').hidden) closeInquiry();
    });
  }

  function init() {
    if (typeof window.SAMPLE_DATA === 'undefined' && !document.getElementById('btnSample')) return;
    bindEvents();
    renderResult();
  }

  /* 테스트·검증용 공개 API */
  window.SettlementAuditor = {
    state: state,
    analyze: analyze,
    detectTable: detectTable,
    guessMapping: guessMapping,
    parseMoney: parseMoney,
    toIso: toIso,
    normalizeId: normalizeId,
    groupChannel: groupChannel,
    buildInquiry: buildInquiry,
    buildReportWorkbook: buildReportWorkbook,
    buildCsv: buildCsv,
    reportRows: reportRows,
    DEFAULT_RATES: DEFAULT_RATES,
    loadSample: loadSample,
    runAnalysis: runAnalysis,
    getVisibleRows: getVisibleRows,
    handleFile: handleFile
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
