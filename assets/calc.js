/* ラボノート 無料化学計算ツール 計算コア
 * ブラウザでは window.LabCalc、Node では require() で使えます。外部通信はありません。
 * 数値は「入力した文字」をそのまま十進数として扱い、BigInt で丸めるので
 * 2.675 のような二進小数の誤差で四捨五入がずれることがありません。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.LabCalc = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /* ---------- 文字の正規化 ---------- */
  function toHalf(s) {
    return String(s == null ? "" : s)
      .replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[．。]/g, ".").replace(/[－ー−‐]/g, "-").replace(/＋/g, "+")
      .replace(/[×✕＊*]/g, "x").replace(/[÷／]/g, "/")
      .replace(/，/g, ",").replace(/\u3000/g, " ");
  }

  /* ---------- 十進数の解析 ----------
   * 戻り値: { neg, digits: 先頭0なしの数字列(BigInt), scale: 小数点以下の桁数, text, sig, ambiguous, exp }
   * 値 = (-1)^neg × digits × 10^(-scale)
   */
  function parseDec(input) {
    var raw = toHalf(input).trim().replace(/,/g, "");
    if (raw === "") throw new Error("数値を入力してください。");
    var s = raw;
    var exp = 0, hasExp = false;
    var m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*(?:[eE]|x\s*10\s*\^?)\s*([+-]?\d+)$/);
    if (m) { s = m[1]; exp = parseInt(m[2], 10); hasExp = true; }
    if (!/^[+-]?\d*\.?\d+$|^[+-]?\d+\.$/.test(s) || !/\d/.test(s)) throw new Error("「" + raw + "」は数値として読み取れません。");
    var neg = false;
    if (s[0] === "+" || s[0] === "-") { neg = s[0] === "-"; s = s.slice(1); }
    var dot = s.indexOf(".");
    var intPart = dot < 0 ? s : s.slice(0, dot);
    var fracPart = dot < 0 ? "" : s.slice(dot + 1);
    var all = (intPart + fracPart).replace(/^0+/, "");
    var scale = fracPart.length - exp;
    if (all === "") { neg = false; all = "0"; }
    // 有効数字
    var info = sigInfo(intPart, fracPart, dot >= 0);
    if (hasExp) { info.ambiguous = false; } // 指数表記なら仮数部の書き方で有効数字が決まる
    if (all === "0") info = { sig: 0, ambiguous: false, zero: true };
    return { neg: neg, digits: all, scale: scale, text: raw, sig: info.sig, ambiguous: info.ambiguous, zero: !!info.zero, hadDot: dot >= 0, hasExp: hasExp };
  }

  function sigInfo(intPart, fracPart, hadDot) {
    var joined = intPart + fracPart;
    var stripped = joined.replace(/^0+/, "");
    if (stripped === "") return { sig: 0, ambiguous: false };
    if (fracPart.length > 0 || hadDot) {
      // 小数点あり: 先頭の0以外はすべて有効（0.00120 → 3桁、1200. → 4桁）
      if (/^0*$/.test(intPart)) {
        // 1未満: 小数点以下の先頭の0は数えない
        return { sig: fracPart.replace(/^0+/, "").length, ambiguous: false };
      }
      return { sig: stripped.length, ambiguous: false };
    }
    // 小数点なしの整数: 末尾の0は有効かどうか決まらない（1200 → 2〜4桁）
    var noTrail = stripped.replace(/0+$/, "");
    var ambiguous = noTrail.length !== stripped.length;
    return { sig: noTrail.length === 0 ? stripped.length : noTrail.length, ambiguous: ambiguous, maxSig: stripped.length };
  }

  function bigPow10(n) { return 10n ** BigInt(n); }
  function signed(d) { return (d.neg ? -1n : 1n) * BigInt(d.digits); }

  /* 四捨五入（絶対値で大きい方へ）: v / 10^k を整数に丸める */
  function divRound(v, k) {
    if (k <= 0) return v * bigPow10(-k);
    var p = bigPow10(k);
    var a = v < 0n ? -v : v;
    var q = a / p, r = a % p;
    if (r * 2n >= p) q += 1n;
    return v < 0n ? -q : q;
  }

  function toNumber(v, scale) { return Number(v) / Math.pow(10, scale); }

  /* 整数 v × 10^(-scale) を固定小数の文字列にする。scale<0 なら末尾に 0 を付ける */
  function formatScaled(v, scale) {
    var neg = v < 0n;
    var s = (neg ? -v : v).toString();
    var out;
    if (scale > 0) {
      while (s.length <= scale) s = "0" + s;
      out = s.slice(0, s.length - scale) + "." + s.slice(s.length - scale);
    } else {
      out = s + "0".repeat(-scale);
    }
    return (neg && /[1-9]/.test(out) ? "-" : "") + out;
  }

  /* 有効数字 n 桁で丸める。戻り値 { text, sci, value, sig, exp, intTrailing } */
  function roundSig(d, n) {
    n = Math.floor(Number(n));
    if (!(n >= 1 && n <= 15)) throw new Error("有効数字は1〜15桁で指定してください。");
    var v = signed(d);
    if (v === 0n) {
      var z = n > 1 ? "0." + "0".repeat(n - 1) : "0";
      return { text: z, sci: z, value: 0, sig: n, exp: 0, intTrailing: false };
    }
    var L = d.digits.length;
    var E = L - 1 - d.scale;              // 先頭の桁の 10 の指数
    var k = L - n;                         // 削る桁数（負なら 0 を補う）
    var r = divRound(v, k);                // 丸めた有効数字 n 桁（繰り上がりで n+1 桁になりうる）
    var rs = (r < 0n ? -r : r).toString();
    if (rs.length > n) { E += 1; rs = rs.slice(0, n); r = r / 10n; }
    var scaleOut = n - 1 - E;              // r × 10^(E-(n-1))
    var sci = sciString(r, n, E);
    var text = (E >= -4 && E <= 6) ? formatScaled(r, scaleOut) : sci;
    var intTrailing = /^\d+$/.test(text) && n > 1 && text.replace("-", "").endsWith("0");
    return { text: text, sci: sci, value: toNumber(r, scaleOut), sig: n, exp: E, intTrailing: intTrailing };
  }

  function sciString(r, n, E) {
    if (r === 0n) return "0";
    var neg = r < 0n;
    var s = (neg ? -r : r).toString();
    var mant = s[0] + (n > 1 ? "." + s.slice(1, n).padEnd(n - 1, "0") : "");
    return (neg ? "-" : "") + mant + (E !== 0 ? "×10^" + E : "");
  }

  /* 小数点以下 p 桁で丸める */
  function roundDec(d, p) {
    p = Math.floor(Number(p));
    if (!(p >= -10 && p <= 15)) throw new Error("小数点以下の桁数は -10〜15 で指定してください。");
    var v = signed(d);
    var r, scale;
    r = divRound(v, d.scale - p); scale = p;   // p<0: 10, 100 の位で丸める
    var text = formatScaled(r, p);
    return { text: text, value: Number(r) * Math.pow(10, -scale), places: p };
  }

  /* 小数点以下 p 桁で丸める */
  /* 四則演算の有効数字処理 */
  function calcSig(aStr, op, bStr) {
    var a = parseDec(aStr), b = parseDec(bStr);
    op = toHalf(op).trim();
    var A = toNumber(signed(a), a.scale), B = toNumber(signed(b), b.scale);
    var exact, rule, res;
    if (op === "+" || op === "-") {
      exact = op === "+" ? A + B : A - B;
      // 小数点以下の桁数が少ない方に合わせる（scale は指数表記も反映）
      var p = Math.min(a.scale, b.scale);
      var dd = fromNumber(exact);
      res = roundDec(dd, p);
      rule = "足し算・引き算では、小数点以下の桁数が少ない方に合わせて、小数点以下 " + p + " 桁に丸めます。";
      return { exact: exact, text: res.text, rule: rule, a: a, b: b, ambiguous: a.ambiguous || b.ambiguous };
    }
    if (op === "x" || op === "*" || op === "/" || op === "÷") {
      if ((op === "/" || op === "÷") && B === 0) throw new Error("0 で割ることはできません。");
      exact = (op === "x" || op === "*") ? A * B : A / B;
      var n = Math.min(a.sig || 1, b.sig || 1);
      if (a.zero || b.zero) n = 1;
      res = roundSig(fromNumber(exact), n);
      rule = "掛け算・割り算では、有効数字の桁数が少ない方に合わせて、有効数字 " + n + " 桁に丸めます。";
      return { exact: exact, text: (res.intTrailing ? res.sci : res.text), sci: res.sci, rule: rule, a: a, b: b, ambiguous: a.ambiguous || b.ambiguous };
    }
    throw new Error("演算子は ＋ − × ÷ のどれかにしてください。");
  }

  /* 浮動小数点数を、表示上の十進に近い十進数に戻す（計算結果の丸め用） */
  function fromNumber(x) {
    if (!isFinite(x)) throw new Error("計算結果が数値になりません。");
    var s = x.toPrecision(15);
    return parseDec(s);
  }

  /* ---------- モル濃度・希釈 ---------- */
  var VOL = { L: 1, mL: 1e-3, "µL": 1e-6, uL: 1e-6 };
  var CONC = { "mol/L": 1, "mmol/L": 1e-3 };
  var MASS = { g: 1, mg: 1e-3 };
  function pos(x, name) { var v = Number(toHalf(x)); if (!isFinite(v) || v <= 0) throw new Error(name + "は 0 より大きい数値を入れてください。"); return v; }
  function nonneg(x, name) { var v = Number(toHalf(x)); if (!isFinite(v) || v < 0) throw new Error(name + "は 0 以上の数値を入れてください。"); return v; }

  /* モル濃度 c [mol/L] = (m[g] / M[g/mol]) / V[L] */
  function molarityFromMass(mass, massU, mw, vol, volU) {
    var m = nonneg(mass, "質量") * (MASS[massU] || 1);
    var M = pos(mw, "分子量");
    var V = pos(vol, "体積") * (VOL[volU] || 1);
    var mol = m / M;
    return { mol: mol, molarity: mol / V };
  }
  /* 必要な質量 m[g] = c[mol/L] × V[L] × M */
  function massForMolarity(c, cU, vol, volU, mw) {
    var cc = nonneg(c, "濃度") * (CONC[cU] || 1);
    var V = pos(vol, "体積") * (VOL[volU] || 1);
    var M = pos(mw, "分子量");
    return { mass_g: cc * V * M, mol: cc * V };
  }
  /* 質量パーセントと密度からモル濃度: c = 10 × w[%] × ρ[g/mL] / M */
  function molarityFromWeightPercent(w, density, mw) {
    var ww = nonneg(w, "質量パーセント"); if (ww > 100) throw new Error("質量パーセントは 100 以下にしてください。");
    var rho = pos(density, "密度");
    var M = pos(mw, "分子量");
    return { molarity: 10 * ww * rho / M };
  }
  /* C1 V1 = C2 V2。unknown は "C1","V1","C2","V2" のどれか。濃度・体積は同じ単位どうしで計算 */
  function dilution(vals, unknown) {
    var keys = ["C1", "V1", "C2", "V2"].filter(function (k) { return k !== unknown; });
    var v = {};
    keys.forEach(function (k) { v[k] = k[0] === "C" ? nonneg(vals[k], k) : pos(vals[k], k); });
    var r;
    if (unknown === "V1") { if (v.C1 === 0) throw new Error("C₁ が 0 だと V₁ を求められません。"); r = v.C2 * v.V2 / v.C1; }
    else if (unknown === "C1") r = v.C2 * v.V2 / v.V1;
    else if (unknown === "V2") { if (v.C2 === 0) throw new Error("C₂ が 0 だと V₂ を求められません。"); r = v.C1 * v.V1 / v.C2; }
    else if (unknown === "C2") r = v.C1 * v.V1 / v.V2;
    else throw new Error("求める値を選んでください。");
    var out = { value: r };
    var C1 = unknown === "C1" ? r : v.C1, C2 = unknown === "C2" ? r : v.C2;
    var V1 = unknown === "V1" ? r : v.V1, V2 = unknown === "V2" ? r : v.V2;
    out.warn = [];
    if (C1 < C2) out.warn.push("元の溶液の濃度 C₁ が、作る溶液の濃度 C₂ より薄くなっています。希釈では C₁ ≧ C₂ になるはずです。");
    if (V1 > V2) out.warn.push("採取する量 V₁ が、作る溶液の体積 V₂ より多くなっています。入力を確認してください。");
    out.solvent = V2 - V1;
    return out;
  }

  /* ---------- 簡易直線回帰 ---------- */
  function parsePairs(text) {
    var pts = [], skipped = [];
    toHalf(text).split(/\r?\n/).forEach(function (line, i) {
      var t = line.trim();
      if (!t || t[0] === "#") return;
      var tok = t.split(/[\s,\t;]+/).filter(Boolean);
      if (tok.length < 2) { if (!/^[\d.eE+-]/.test(t)) { skipped.push(i + 1); return; } throw new Error((i + 1) + "行目: 数値が2つ必要です。"); }
      var x = Number(tok[0]), y = Number(tok[1]);
      if (!isFinite(x) || !isFinite(y)) {
        if (i === 0 || !/^[\d.+-]/.test(tok[0])) { skipped.push(i + 1); return; } // 見出し行
        throw new Error((i + 1) + "行目: 数値として読めない値があります。");
      }
      pts.push([x, y]);
    });
    return { points: pts, skipped: skipped };
  }
  function linreg(points) {
    var n = points.length;
    if (n < 2) throw new Error("データは2点以上必要です。");
    var sx = 0, sy = 0;
    points.forEach(function (p) { sx += p[0]; sy += p[1]; });
    var mx = sx / n, my = sy / n;
    var Sxx = 0, Syy = 0, Sxy = 0;
    points.forEach(function (p) { var dx = p[0] - mx, dy = p[1] - my; Sxx += dx * dx; Syy += dy * dy; Sxy += dx * dy; });
    if (Sxx === 0) throw new Error("x の値がすべて同じなので、直線を当てはめられません。");
    var slope = Sxy / Sxx, intercept = my - slope * mx;
    var r = Syy === 0 ? NaN : Sxy / Math.sqrt(Sxx * Syy);
    var sse = 0;
    var fitted = points.map(function (p) { var yh = slope * p[0] + intercept; sse += (p[1] - yh) * (p[1] - yh); return { x: p[0], y: p[1], yhat: yh, resid: p[1] - yh }; });
    var syx = n > 2 ? Math.sqrt(sse / (n - 2)) : NaN;
    return { n: n, slope: slope, intercept: intercept, r: r, r2: isNaN(r) ? NaN : r * r, syx: syx, meanX: mx, meanY: my, Sxx: Sxx, fitted: fitted,
      xmin: Math.min.apply(null, points.map(function (p) { return p[0]; })), xmax: Math.max.apply(null, points.map(function (p) { return p[0]; })) };
  }
  /* ---------- 誤差伝播（簡易版） ----------
   * 各変数の不確かさ（標準不確かさ・標準偏差に相当）は互いに独立と仮定し、二乗和平方根で合成する。
   * terms: [{ x: 値, u: 不確かさ, rel: true なら u は相対不確かさ[%], op: "+"|"-"|"*"|"/" }]
   */
  function num(x, name) {
    if (typeof x === "number") { if (!isFinite(x)) throw new Error(name + "を数値で入力してください。"); return x; }
    var s = toHalf(x).trim().replace(/,/g, "");
    if (s === "") throw new Error(name + "を入力してください。");
    var d;
    try { d = parseDec(s); } catch (e) { throw new Error((name ? name + "の" : "") + "「" + s + "」は数値として読み取れません。"); }
    return toNumber(signed(d), d.scale);
  }
  function uncOf(t, i) {
    var x = num(t.x, (i + 1) + "番目の値");
    var u = num(t.u, (i + 1) + "番目の不確かさ");
    if (u < 0) throw new Error((i + 1) + "番目の不確かさは 0 以上にしてください。");
    if (t.rel) {
      if (x === 0) throw new Error((i + 1) + "番目の値が 0 のときは、相対不確かさ（%）ではなく絶対値で入れてください。");
      u = Math.abs(x) * u / 100;
    }
    return { x: x, u: u, op: t.op };
  }
  function errorProp(mode, terms, extra) {
    if (!terms || terms.length < 1) throw new Error("値を入力してください。");
    var T = terms.map(uncOf);
    var y, abs, rel, rows = [], formula, warn = [];
    if (mode === "sum") {
      if (T.length < 2) throw new Error("和・差では2つ以上の値を入れてください。");
      y = 0; var ss = 0;
      T.forEach(function (t, i) {
        var sgn = (i === 0) ? 1 : (t.op === "-" ? -1 : 1);
        y += sgn * t.x;
        ss += t.u * t.u;
        rows.push({ x: t.x, u: t.u, op: i === 0 ? "" : (sgn < 0 ? "−" : "＋"), contrib: t.u, share: 0 });
      });
      abs = Math.sqrt(ss);
      rows.forEach(function (r) { r.share = ss > 0 ? 100 * r.contrib * r.contrib / ss : 0; });
      formula = "u(y) ＝ √(u(a)² ＋ u(b)² ＋ …)";
    } else if (mode === "prod") {
      if (T.length < 2) throw new Error("積・商では2つ以上の値を入れてください。");
      y = 1; var ss2 = 0;
      T.forEach(function (t, i) {
        if (t.x === 0) throw new Error((i + 1) + "番目の値が 0 なので、積・商の相対不確かさを計算できません。");
        var div = i > 0 && t.op === "/";
        y = div ? y / t.x : y * t.x;
        var r = t.u / Math.abs(t.x);
        ss2 += r * r;
        rows.push({ x: t.x, u: t.u, op: i === 0 ? "" : (div ? "÷" : "×"), rel: 100 * r, share: 0 });
      });
      rel = Math.sqrt(ss2);
      abs = Math.abs(y) * rel;
      rows.forEach(function (r) { r.share = ss2 > 0 ? 100 * (r.rel / 100) * (r.rel / 100) / ss2 : 0; });
      formula = "u(y)/|y| ＝ √{(u(a)/a)² ＋ (u(b)/b)² ＋ …}";
    } else if (mode === "pow") {
      var t0 = T[0];
      var n = num(extra && extra.n, "指数 n");
      if (t0.x === 0 && n < 1) throw new Error("値が 0 で指数が 1 未満のときは、不確かさを計算できません。");
      if (t0.x < 0 && Math.abs(n - Math.round(n)) > 1e-12) throw new Error("値が負のときは、指数 n を整数にしてください。");
      y = Math.pow(t0.x, n);
      if (!isFinite(y)) throw new Error("計算結果が数値になりません。");
      if (t0.x === 0) { abs = (n === 1) ? t0.u : 0; rel = y !== 0 ? abs / Math.abs(y) : NaN; }
      else { rel = Math.abs(n) * t0.u / Math.abs(t0.x); abs = Math.abs(y) * rel; }
      rows.push({ x: t0.x, u: t0.u, op: "", rel: t0.x === 0 ? NaN : 100 * t0.u / Math.abs(t0.x), share: 100 });
      formula = "u(y)/|y| ＝ |n| × u(x)/|x|";
    } else throw new Error("計算の種類を選んでください。");
    if (rel === undefined) rel = y !== 0 ? abs / Math.abs(y) : NaN;
    if (y === 0 && mode === "sum") warn.push("結果が 0 なので、相対不確かさは表示できません。");
    if (isFinite(rel) && rel > 0.1) warn.push("相対不確かさが 10% を超えています。誤差伝播の式は不確かさが小さいときの近似なので、結果は目安として見てください。");
    return { mode: mode, y: y, abs: abs, rel: rel, relPct: rel * 100, rows: rows, formula: formula, warn: warn, n: mode === "pow" ? num(extra.n, "指数 n") : undefined };
  }

  /* ---------- 外れ値検定 ---------- */
  /* Dixon Q（r10）の臨界値 n=3..10（両側）。出典: Rorabacher, Anal. Chem. 1991, 63, 139–146, Table I */
  var QTAB = {
    90: [0.941, 0.765, 0.642, 0.560, 0.507, 0.468, 0.437, 0.412],
    95: [0.970, 0.829, 0.710, 0.625, 0.568, 0.526, 0.493, 0.466],
    99: [0.994, 0.926, 0.821, 0.740, 0.680, 0.634, 0.598, 0.568]
  };
  /* Grubbs 検定の臨界値 n=3..20（両側）。G_crit = ((n−1)/√n)·√(t²/(n−2+t²)), t = t(1−α/(2n), n−2) を計算し公表表と照合 */
  var GTAB = {
    95: [1.1543, 1.4812, 1.7150, 1.8871, 2.0200, 2.1266, 2.2150, 2.2900, 2.3547, 2.4116, 2.4620, 2.5073, 2.5483, 2.5857, 2.6200, 2.6516, 2.6809, 2.7082],
    99: [1.1547, 1.4962, 1.7637, 1.9728, 2.1391, 2.2744, 2.3868, 2.4821, 2.5641, 2.6357, 2.6990, 2.7554, 2.8061, 2.8521, 2.8940, 2.9325, 2.9680, 3.0008]
  };
  /* 数値の並びを読む。改行・空白・タブ・カンマ・読点区切り。# 以降はコメント */
  function parseList(text) {
    var vals = [];
    toHalf(text).split(/\r?\n/).forEach(function (line, i) {
      var t = line.replace(/#.*$/, "").trim();
      if (!t) return;
      t.split(/[\s,、;，]+/).filter(Boolean).forEach(function (tok) {
        var v;
        try { v = num(tok, ""); } catch (e) { throw new Error((i + 1) + "行目: 「" + tok + "」は数値として読み取れません。"); }
        vals.push(v);
      });
    });
    return { values: vals };
  }
  function basicStats(v) {
    var n = v.length, s = 0;
    v.forEach(function (x) { s += x; });
    var mean = s / n, ss = 0;
    v.forEach(function (x) { ss += (x - mean) * (x - mean); });
    var sorted = v.slice().sort(function (a, b) { return a - b; });
    var med = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
    return { n: n, mean: mean, sd: n >= 2 ? Math.sqrt(ss / (n - 1)) : NaN, median: med, min: sorted[0], max: sorted[n - 1], sorted: sorted };
  }
  function dixonQ(v, conf) {
    conf = Number(conf || 95);
    if (!QTAB[conf]) throw new Error("信頼水準は 90%、95%、99% から選んでください。");
    var n = v.length;
    if (n < 3 || n > 10) throw new Error("Dixon の Q 検定は 3〜10 個のデータで使えます（現在 " + n + " 個）。");
    var s = v.slice().sort(function (a, b) { return a - b; }), range = s[n - 1] - s[0];
    if (range === 0) throw new Error("すべて同じ値のため判定できません。");
    var qLow = (s[1] - s[0]) / range, qHigh = (s[n - 1] - s[n - 2]) / range;
    var crit = QTAB[conf][n - 3];
    var cand;
    if (Math.abs(qHigh - qLow) < 1e-12) cand = [{ value: s[0], side: "最小値", Q: qLow }, { value: s[n - 1], side: "最大値", Q: qHigh }];
    else cand = qHigh > qLow ? [{ value: s[n - 1], side: "最大値", Q: qHigh }] : [{ value: s[0], side: "最小値", Q: qLow }];
    var Q = cand[0].Q;
    return { test: "Q", n: n, conf: conf, sorted: s, range: range, qLow: qLow, qHigh: qHigh, candidates: cand, value: cand[0].value, side: cand[0].side, Q: Q, crit: crit, outlier: Q > crit };
  }
  function grubbsTest(v, conf) {
    conf = Number(conf || 95);
    if (!GTAB[conf]) throw new Error("信頼水準は 95%、99% から選んでください。");
    var n = v.length;
    if (n < 3 || n > 20) throw new Error("この簡易版の Grubbs 検定は 3〜20 個のデータで使えます（現在 " + n + " 個）。");
    var st = basicStats(v);
    if (!(st.sd > 0)) throw new Error("標準偏差が 0（すべて同じ値）のため判定できません。");
    var dev = 0, val = v[0];
    v.forEach(function (x) { var d = Math.abs(x - st.mean); if (d > dev) { dev = d; val = x; } });
    var G = dev / st.sd, crit = GTAB[conf][n - 3];
    return { test: "G", n: n, conf: conf, mean: st.mean, sd: st.sd, value: val, side: val >= st.mean ? "平均より大きい側" : "平均より小さい側", G: G, crit: crit, outlier: G > crit };
  }

  /* 表示用: 有効数字 n 桁 */
  /* ---------- pH・緩衝液（簡易版、25 ℃、Kw ＝ 1.0×10⁻¹⁴） ----------
   * 強酸・強塩基: 水の電離も考えた電荷収支 [H⁺] − Kw/[H⁺] ＝ C（強酸）を解く。
   * 弱酸: HA ⇌ H⁺ ＋ A⁻ の平衡と電荷収支から、[H⁺] の三次方程式
   *   [H⁺]³ ＋ Ka[H⁺]² − (Ka·C ＋ Kw)[H⁺] − Ka·Kw ＝ 0 を二分法で解く。
   * 緩衝液: Henderson-Hasselbalch 式 pH ＝ pKa ＋ log₁₀([A⁻]/[HA])（活量係数・水の電離は無視）。
   */
  var KW = 1.0e-14;
  function posNum(x, name) {
    var v = num(x, name);
    if (!(v > 0)) throw new Error(name + "は 0 より大きい値にしてください。");
    return v;
  }
  function strongPH(C, kind) {
    var label = kind === "base" ? "強塩基の濃度" : "強酸の濃度";
    var c = posNum(C, label);
    if (c > 10) throw new Error(label + "は 10 mol/L 以下で入力してください。");
    var x = (c + Math.sqrt(c * c + 4 * KW)) / 2;          // 強酸なら [H⁺]、強塩基なら [OH⁻]
    var H = kind === "base" ? KW / x : x;
    var OH = kind === "base" ? x : KW / x;
    var simple = kind === "base" ? 14 + Math.log10(c) : -Math.log10(c);
    var pH = -Math.log10(H);
    var warn = [];
    if (Math.abs(pH - simple) >= 0.01) warn.push("濃度が薄いため、水の電離を無視した簡単な計算（pH ＝ " + simple.toFixed(2) + "）とは差が出ます。この結果は水の電離を考えた値です。");
    if (c > 1) warn.push("濃度が 1 mol/L を超えると、イオン同士の相互作用（活量）の影響が大きくなり、計算値と実測値がずれます。");
    return { kind: kind === "base" ? "base" : "acid", C: c, H: H, OH: OH, pH: pH, pOH: -Math.log10(OH), simple: simple, warn: warn };
  }
  function kaFrom(pKa) { return Math.pow(10, -pKa); }
  function weakAcidPH(C, pKa) {
    var c = posNum(C, "弱酸の濃度");
    var p = num(pKa, "pKa");
    if (p < -2 || p > 14) throw new Error("pKa は −2〜14 の範囲で入力してください。");
    if (c > 10) throw new Error("弱酸の濃度は 10 mol/L 以下で入力してください。");
    var Ka = kaFrom(p);
    function f(H) { return H * H * H + Ka * H * H - (Ka * c + KW) * H - Ka * KW; }
    var lo = 0, hi = c + Math.sqrt(KW) + 1e-7;
    for (var i = 0; i < 300; i++) { var mid = (lo + hi) / 2; if (f(mid) > 0) hi = mid; else lo = mid; }
    var H = (lo + hi) / 2;
    var quad = (-Ka + Math.sqrt(Ka * Ka + 4 * Ka * c)) / 2;   // 水の電離を無視、HA の減少を考える
    var approx = Math.sqrt(Ka * c);                          // さらに HA の減少も無視
    var diss = (H - KW / H) / c;                              // 電離度 ＝ [A⁻]/C
    var pH = -Math.log10(H);
    var warn = [];
    if (Math.abs(pH + Math.log10(approx)) >= 0.05) warn.push("近似式 [H⁺] ≈ √(Ka·C) の値（pH ＝ " + (-Math.log10(approx)).toFixed(2) + "）とは差があります。酸が弱い・濃度が薄い・pKa が小さい場合は、近似が成り立ちにくくなります。");
    if (p < 0) warn.push("pKa が 0 より小さい酸はかなり強い酸で、実際にはほぼ完全に電離していると考えられます。");
    return { C: c, pKa: p, Ka: Ka, H: H, pH: pH, pOH: 14 - pH, quad: quad, pHquad: -Math.log10(quad), approx: approx, pHapprox: -Math.log10(approx), diss: diss, warn: warn };
  }
  function hhPH(pKa, ha, a) {
    var p = num(pKa, "pKa");
    if (p < -2 || p > 16) throw new Error("pKa は −2〜16 の範囲で入力してください。");
    var x = posNum(ha, "弱酸 HA の量"), y = posNum(a, "共役塩基 A⁻ の量");
    var ratio = y / x;
    var pH = p + Math.log10(ratio);
    var warn = [];
    if (pH < p - 1 || pH > p + 1) warn.push("pH が pKa ± 1 の範囲の外です。緩衝作用が弱い領域で、Henderson-Hasselbalch 式の値と実際の pH がずれやすくなります。");
    if (pH < 0 || pH > 14) warn.push("計算上の pH が 0〜14 の範囲の外です。入力した pKa や比を確かめてください。");
    return { pKa: p, ha: x, a: y, ratio: ratio, pH: pH, warn: warn };
  }
  function hhFromMix(pKa, cHA, vHA, cA, vA) {
    var cha = posNum(cHA, "HA 溶液の濃度"), vha = posNum(vHA, "HA 溶液の体積");
    var ca = posNum(cA, "A⁻ 溶液の濃度"), va = posNum(vA, "A⁻ 溶液の体積");
    var nHA = cha * vha, nA = ca * va;
    var r = hhPH(pKa, nHA, nA);
    r.cHA = cha; r.vHA = vha; r.cA = ca; r.vA = va; r.nHA = nHA; r.nA = nA; r.vTotal = vha + va;
    r.cHAmix = nHA / (vha + va); r.cAmix = nA / (vha + va);
    if (r.cHAmix + r.cAmix < 1e-3) r.warn.push("混合後の濃度が 1 mmol/L より薄いため、水の電離の影響で Henderson-Hasselbalch 式の値からずれやすくなります。");
    return r;
  }
  function hhRatio(pKa, pH, total, vol) {
    var p = num(pKa, "pKa");
    if (p < -2 || p > 16) throw new Error("pKa は −2〜16 の範囲で入力してください。");
    var t = num(pH, "目標の pH");
    if (t < -2 || t > 16) throw new Error("目標の pH は −2〜16 の範囲で入力してください。");
    var ratio = Math.pow(10, t - p);
    var warn = [];
    if (Math.abs(t - p) > 1) warn.push("目標の pH が pKa から 1 以上離れています。この領域では緩衝作用が弱く、比のわずかな違いで pH が大きく変わります。pKa が目標 pH に近い弱酸を選ぶのがおすすめです。");
    var out = { pKa: p, pH: t, ratio: ratio, fracA: ratio / (1 + ratio), fracHA: 1 / (1 + ratio), warn: warn };
    var hasT = !(total === undefined || total === null || String(total).trim() === "");
    if (hasT) {
      var ct = posNum(total, "全濃度（[HA] ＋ [A⁻]）");
      out.total = ct;
      out.cA = ct * ratio / (1 + ratio);
      out.cHA = ct / (1 + ratio);
      var hasV = !(vol === undefined || vol === null || String(vol).trim() === "");
      if (hasV) {
        var V = posNum(vol, "作る体積");
        out.vol = V;
        out.nA = out.cA * V / 1000;   // mol（V は mL）
        out.nHA = out.cHA * V / 1000;
      }
    }
    return out;
  }
  function fmtSig(x, n) {
    if (x == null || !isFinite(x)) return "—";
    if (x === 0) return "0";
    return roundSig(fromNumber(x), n || 4).text;
  }
  function fmtNum(x, d) {
    if (x == null || !isFinite(x)) return "—";
    var s = x.toFixed(d == null ? 4 : d);
    return s;
  }

  /* ---------- 吸光度と濃度（ランベルト・ベールの法則、2026-12-20 追加） ----------
   * A ＝ ε・c・l（ε: L mol⁻¹ cm⁻¹、c: mol/L、l: cm）。透過率 T（0〜1）とは A ＝ −log₁₀T。
   * 希釈: 測定液の濃度 × 希釈倍率。検量線 y ＝ a・c ＋ b: c ＝ (y − b) ÷ a。
   */
  function nnNum(x, name) {
    var v = num(x, name);
    if (v < 0) throw new Error(name + "は 0 以上の値にしてください。");
    return v;
  }
  function blank(x) { return x == null || (typeof x !== "number" && toHalf(x).trim() === ""); }
  function beerLambert(target, A, eps, c, l) {
    target = target || "c";
    var warn = [], out = { target: target };
    if (target === "c") {
      var a1 = nnNum(A, "吸光度 A"), e1 = posNum(eps, "モル吸光係数 ε"), l1 = posNum(l, "光路長 l");
      out.A = a1; out.eps = e1; out.l = l1; out.c = a1 / (e1 * l1);
    } else if (target === "A") {
      var e2 = posNum(eps, "モル吸光係数 ε"), c2 = nnNum(c, "濃度 c"), l2 = posNum(l, "光路長 l");
      out.eps = e2; out.c = c2; out.l = l2; out.A = e2 * c2 * l2;
    } else if (target === "eps") {
      var a3 = nnNum(A, "吸光度 A"), c3 = posNum(c, "濃度 c"), l3 = posNum(l, "光路長 l");
      out.A = a3; out.c = c3; out.l = l3; out.eps = a3 / (c3 * l3);
    } else throw new Error("求めるものを選んでください。");
    if (out.A > 2) warn.push("吸光度が 2 を超えています。多くの分光光度計では吸光度が大きいと直線関係からずれやすく、誤差も大きくなります。試料を薄めて測り直すことを検討してください。");
    else if (out.A > 0 && out.A < 0.05) warn.push("吸光度が 0.05 未満です。読み取りの誤差が濃度に大きく影響しやすい範囲です。");
    out.T = Math.pow(10, -out.A); out.Tpct = out.T * 100;
    out.warn = warn;
    return out;
  }
  function transmittanceAbsorbance(mode, value) {
    var warn = [];
    if (mode === "T2A") {
      var T = posNum(value, "透過率 T");
      if (T > 1) throw new Error("透過率 T は 1 以下（100 % 以下）の値にしてください。% で入れた場合は 100 で割ってください。");
      if (T < 0.01) warn.push("透過率が 1 % 未満（吸光度 2 超）です。測定の誤差が大きくなりやすい範囲です。");
      return { mode: mode, T: T, Tpct: T * 100, A: -Math.log10(T), warn: warn };
    } else if (mode === "pct2A") {
      var pct = posNum(value, "透過率 %T");
      if (pct > 100) throw new Error("透過率 %T は 100 % 以下の値にしてください。");
      if (pct < 1) warn.push("透過率が 1 % 未満（吸光度 2 超）です。測定の誤差が大きくなりやすい範囲です。");
      return { mode: mode, T: pct / 100, Tpct: pct, A: -Math.log10(pct / 100), warn: warn };
    } else if (mode === "A2T") {
      var A = nnNum(value, "吸光度 A");
      if (A > 2) warn.push("吸光度が 2 を超えています（透過率 1 % 未満）。測定の誤差が大きくなりやすい範囲です。");
      var t = Math.pow(10, -A);
      return { mode: mode, A: A, T: t, Tpct: t * 100, warn: warn };
    }
    throw new Error("変換の向きを選んでください。");
  }
  function dilutionFactorOf(factor, vSample, vFinal) {
    if (!blank(factor)) {
      var f = posNum(factor, "希釈倍率");
      if (f < 1) throw new Error("希釈倍率は 1 以上にしてください（薄めていない場合は 1）。");
      return { factor: f, how: "倍率" };
    }
    if (blank(vSample) && blank(vFinal)) return { factor: 1, how: "希釈なし" };
    var vs = posNum(vSample, "試料の体積"), vf = posNum(vFinal, "希釈後の体積");
    if (vf < vs) throw new Error("希釈後の体積は、試料の体積以上にしてください。");
    return { factor: vf / vs, how: "体積", vSample: vs, vFinal: vf };
  }
  function concOriginal(cMeas, mw, factor, vSample, vFinal) {
    var cm = nnNum(cMeas, "測定液の濃度");
    var d = dilutionFactorOf(factor, vSample, vFinal);
    var out = { cMeas: cm, factor: d.factor, how: d.how, cOrig: cm * d.factor, warn: [] };
    if (!blank(mw)) { var m = posNum(mw, "モル質量"); out.mw = m; out.massConc = out.cOrig * m; }
    return out;
  }
  function absorbanceToConc(A, eps, l, factor, vSample, vFinal, mw) {
    var r = beerLambert("c", A, eps, null, l);
    var o = concOriginal(r.c, mw, factor, vSample, vFinal);
    return { A: r.A, eps: r.eps, l: r.l, cMeas: r.c, factor: o.factor, how: o.how, cOrig: o.cOrig, mw: o.mw, massConc: o.massConc, T: r.T, Tpct: r.Tpct, warn: r.warn };
  }
  function calibConc(y, a, b, factor, vSample, vFinal) {
    var yy = num(y, "測定値 y（吸光度など）"), aa = num(a, "傾き a"), bb = blank(b) ? 0 : num(b, "切片 b");
    if (aa === 0) throw new Error("傾き a は 0 以外にしてください。");
    var c = (yy - bb) / aa;
    var warn = [];
    if (c < 0) warn.push("求めた濃度が負になりました。傾き・切片の符号や、検量線の式（y ＝ a・c ＋ b）を確かめてください。");
    var d = dilutionFactorOf(factor, vSample, vFinal);
    return { y: yy, a: aa, b: bb, cMeas: c, factor: d.factor, how: d.how, cOrig: c * d.factor, warn: warn };
  }

  return { toHalf: toHalf, parseDec: parseDec, roundSig: roundSig, roundDec: roundDec, calcSig: calcSig,
    molarityFromMass: molarityFromMass, massForMolarity: massForMolarity, molarityFromWeightPercent: molarityFromWeightPercent, dilution: dilution,
    parsePairs: parsePairs, linreg: linreg, fmtSig: fmtSig, fmtNum: fmtNum,
    errorProp: errorProp, parseList: parseList, basicStats: basicStats, dixonQ: dixonQ, grubbsTest: grubbsTest, QTAB: QTAB, GTAB: GTAB,
    beerLambert: beerLambert, transmittanceAbsorbance: transmittanceAbsorbance, absorbanceToConc: absorbanceToConc, concOriginal: concOriginal, calibConc: calibConc,
    strongPH: strongPH, weakAcidPH: weakAcidPH, hhPH: hhPH, hhFromMix: hhFromMix, hhRatio: hhRatio, KW: KW };
});
