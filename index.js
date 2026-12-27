export function phpParseNumber(lexeme) {
	const n = Number.parseFloat(lexeme);
	return Number.isNaN(n) ? 0 : n;
}

export function phpToInt(d) {
	return typeof d === "bigint" ? d : BigInt(Math.trunc(d));
}

export function isOutsideInt(v) {
	// negated so that NaN is outside
	return typeof v === "number" && !(v >= -(2 ** 63) && v < 2 ** 63);
}

function fitsLong(r) {
	return r >= -0x8000000000000000n && r <= 0x7fffffffffffffffn;
}

export function phpAsFloat(v) {
	return typeof v === "bigint" ? Number(v) : v;
}

export function phpTruthy(v) {
	return typeof v === "bigint" ? v !== 0n : v !== 0;
}

export function clampRoundPlaces(digits) {
	const x = phpToInt(digits);
	if (x > 2147483647n) return 2147483647;
	if (x < -2147483648n) return -2147483648;
	return Number(x);
}

const FLOAT_BUF = new DataView(new ArrayBuffer(8));

const POWERS = [
	1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11,
	1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22,
	1.0000000000000001e23, // a tie that libm rounds up
];

export function phpRound(value, digits) {
	if (isOutsideInt(digits)) {
		if (Number.isNaN(digits)) return NaN;
		return digits < 0 ? 0n : value;
	}
	let places = clampRoundPlaces(digits);
	if (typeof value === "bigint") {
		if (places >= 0) return Number(value);
		value = Number(value);
	}
	if (!Number.isFinite(value) || value === 0) return value;
	if (places === 0 && value === Math.trunc(value)) return value;
	if (places < -2147483647) places = -2147483647;

	const absPlaces = places < 0 ? -places : places;
	const exponent = absPlaces > 23 ? floatPow(10, absPlaces) : POWERS[absPlaces];

	let tmp;
	let tmp2;
	if (value >= 0) {
		tmp = Math.floor(places > 0 ? value * exponent : value / exponent);
		tmp2 = tmp + 1;
	} else {
		tmp = Math.ceil(places > 0 ? value * exponent : value / exponent);
		tmp2 = tmp - 1;
	}
	if ((places > 0 ? tmp2 / exponent : tmp2 * exponent) === value) tmp = tmp2;
	if (Math.abs(tmp) >= 1e16) return value;

	const neg = Object.is(tmp, -0) || tmp < 0;
	const half = neg ? -0.5 : 0.5;
	const edge = places > 0
		? Math.abs((tmp + half) / exponent)
		: Math.abs((tmp + half) * exponent);
	if (Math.abs(value) >= edge) tmp = tmp + (neg ? -1 : 1);

	if (absPlaces < 23) {
		tmp = places > 0 ? tmp / exponent : tmp * exponent;
	} else {
		const converted = Number(`${tmp}e${-places}`);
		if (!Number.isFinite(converted)) return value;
		tmp = converted;
	}
	return tmp;
}

// V8's log, exp and pow can be one bit off from libm, which floor and ceil make visible
// low is the second half of the last double-double result
let low = 0;

const SPLIT = 2 ** 27 + 1;

// k * LN2_HI has to be exact
const LN2_HI = 0.6931471803691238;
const LN2_LO = 1.9082149292705877e-10;

function twoProduct(a, b) {
	const p = a * b;
	const ca = SPLIT * a;
	const cb = SPLIT * b;
	const ah = ca - (ca - a);
	const bh = cb - (cb - b);
	const al = a - ah;
	const bl = b - bh;
	low = ah * bh - p + ah * bl + al * bh + al * bl;
	return p;
}

function pow2(n) {
	FLOAT_BUF.setInt32(0, (n + 1023) << 20);
	FLOAT_BUF.setInt32(4, 0);
	return FLOAT_BUF.getFloat64(0);
}

function scalb(x, k) {
	const half = k >> 1;
	return x * pow2(half) * pow2(k - half);
}

// e^(x + xl) / 2^k - 1
function expm1(x, xl, k) {
	const a = x - k * LN2_HI;
	const b = twoProduct(-k, LN2_LO);
	const r = a + b;
	const t = r - a;
	const h = r / 1024;
	const l = (a - (r - t) + (b - t) + low + xl) / 1024;

	const s = twoProduct(h, h) / 2;
	let q = h + s;
	let ql = h - q + s + low / 2 + h * l + l
		+ h * h * h * (1 / 6 + h * (1 / 24 + h * (1 / 120 + h / 720)));
	const n = q + ql;
	ql += q - n;
	q = n;
	for (let i = 0; i < 10; i++) {
		const p = twoProduct(q, q);
		const d = 2 * q;
		const sum = d + p;
		ql = d - sum + p + (low + 2 * q * ql + 2 * ql);
		q = sum;
	}
	low = ql;
	return q;
}

function floatExp(x, xl = 0) {
	if (!(Math.abs(x) < 746)) return Math.exp(x);
	const k = Math.round(x / Math.LN2);
	const q = expm1(x, xl, k);
	const h = 1 + q;
	return scalb(h + (1 - h + q + low), k);
}

function ln(x) {
	const y = Math.log(x);
	const k = Math.round(-y / Math.LN2);
	const q = expm1(-y, 0, k);
	const ql = low;
	const m = scalb(x, k);
	const p = twoProduct(m, q);
	const d = m - 1 + p + (low + m * ql);
	low = d - d * d / 2;
	return y;
}

function floatLn(x) {
	return x < Infinity ? ln(x) + low : x;
}

function floatPow(a, b) {
	if (b === 2) return a * a;
	if (b === 0.5 && a > 0) return Math.sqrt(a);
	// NaN in JS, 1 in C
	if (a === 1 || (a === -1 && (b === Infinity || b === -Infinity))) return 1;
	const isInt = Number.isInteger(b);
	if (a === 10 && isInt && b > -23 && b < 24) {
		return b < 0 ? 1 / POWERS[-b] : POWERS[b];
	}
	const approx = Math.pow(a, b);
	if (approx === 0 || !Number.isFinite(approx) || b === 0 || b === 1) return approx;
	if (isInt && b > 0 && b < 54 && Number.isInteger(a) && Math.abs(approx) < 2 ** 53) {
		let r = 1;
		for (;;) {
			if (b & 1) r *= a;
			b >>= 1;
			if (b === 0) return r;
			a *= a;
		}
	}
	const y = ln(Math.abs(a));
	const yl = low;
	const p = twoProduct(y, b);
	const r = floatExp(p, low + b * yl);
	return approx < 0 ? -r : r;
}

export function phpAdd(a, b) {
	if (typeof a === "bigint" && typeof b === "bigint") {
		const r = a + b;
		if (fitsLong(r)) return r;
		return Number(a) + Number(b);
	}
	return phpAsFloat(a) + phpAsFloat(b);
}

export function phpSub(a, b) {
	if (typeof a === "bigint" && typeof b === "bigint") {
		const r = a - b;
		if (fitsLong(r)) return r;
		return Number(a) - Number(b);
	}
	return phpAsFloat(a) - phpAsFloat(b);
}

export function phpMul(a, b) {
	if (typeof a === "bigint" && typeof b === "bigint") {
		const r = a * b;
		if (fitsLong(r)) return r;
		return Number(a) * Number(b);
	}
	return phpAsFloat(a) * phpAsFloat(b);
}

export function phpDiv(a, b) {
	if (!phpTruthy(b)) throw new Error("Division by zero.");
	if (typeof a === "bigint" && typeof b === "bigint") {
		if (a % b === 0n) {
			const q = a / b;
			if (fitsLong(q)) return q;
		}
		return Number(a) / Number(b);
	}
	return phpAsFloat(a) / phpAsFloat(b);
}

export function phpMod(a, b) {
	if (isOutsideInt(b)) return Number.isNaN(b) ? NaN : a;
	const right = phpToInt(b);
	if (!phpTruthy(right)) throw new Error("Division by zero.");
	return isOutsideInt(a) ? a : phpToInt(a) % right;
}

export function phpFmod(a, b) {
	a = phpAsFloat(a);
	b = phpAsFloat(b);
	if (!phpTruthy(b)) throw new Error("Division by zero.");
	return a % b;
}

export function phpTrunc(x) {
	return isOutsideInt(x) ? x : phpToInt(x);
}

export function phpPow(a, b) {
	// mediawiki has INF even for -0
	if (!phpTruthy(a) && b < 0) return Infinity;
	if (typeof a === "bigint" && typeof b === "bigint" && b >= 0n) {
		if (b === 0n) return 1n;
		if (a === 0n) return 0n;
		if (a === 1n) return 1n;
		if (a === -1n) return (b & 1n) === 0n ? 1n : -1n;

		let result = 1n;
		let base = a;
		let exp = b;
		while (exp > 0n) {
			if (exp & 1n) {
				const next = result * base;
				if (!fitsLong(next)) {
					return Number(result) * Number(base) * floatPow(Number(base), Number(exp - 1n));
				}
				result = next;
			}
			exp >>= 1n;
			if (exp > 0n) {
				const next = base * base;
				if (!fitsLong(next)) {
					return Number(result) * floatPow(Number(base) * Number(base), Number(exp));
				}
				base = next;
			}
		}
		return result;
	}
	return floatPow(phpAsFloat(a), phpAsFloat(b));
}

export function phpNot(v) {
	return phpTruthy(v) ? 0n : 1n;
}

export function phpAnd(a, b) {
	return phpTruthy(a) && phpTruthy(b) ? 1n : 0n;
}

export function phpOr(a, b) {
	return phpTruthy(a) || phpTruthy(b) ? 1n : 0n;
}

export function phpLn(x) {
	x = phpAsFloat(x);
	if (x <= 0) throw new Error("Invalid argument for ln: less than or equal to 0.");
	return floatLn(x);
}

export function phpAsin(x) {
	x = phpAsFloat(x);
	if (x < -1 || x > 1) {
		throw new Error("Invalid argument for asin: less than -1 or greater than 1.");
	}
	return Math.asin(x);
}

export function phpAcos(x) {
	x = phpAsFloat(x);
	if (x < -1 || x > 1) {
		throw new Error("Invalid argument for acos: less than -1 or greater than 1.");
	}
	return Math.acos(x);
}

export function phpSqrt(x) {
	const result = Math.sqrt(phpAsFloat(x));
	if (Number.isNaN(result)) throw new Error("In sqrt: Result is not a number.");
	return result;
}

export function phpNeg(a) {
	// -PHP_INT_MIN overflows to float
	return a === -0x8000000000000000n ? 9223372036854775808 : -a;
}

export function phpAbs(a) {
	if (typeof a === "bigint") return a < 0n ? phpNeg(a) : a;
	return Math.abs(a);
}

export function phpCmp(a, b, op) {
	let cmp;
	if (typeof a === "bigint" && typeof b === "bigint") {
		cmp = a < b ? -1 : a > b ? 1 : 0;
	} else {
		const fa = phpAsFloat(a);
		const fb = phpAsFloat(b);
		if (Number.isNaN(fa) || Number.isNaN(fb)) {
			return op === "<>" ? 1n : 0n;
		}
		cmp = fa < fb ? -1 : fa > fb ? 1 : 0;
	}
	switch (op) {
		case "=": return cmp === 0 ? 1n : 0n;
		case "<>": return cmp !== 0 ? 1n : 0n;
		case "<": return cmp < 0 ? 1n : 0n;
		case ">": return cmp > 0 ? 1n : 0n;
		case "<=": return cmp <= 0 ? 1n : 0n;
		case ">=": return cmp >= 0 ? 1n : 0n;
		default: return 0n;
	}
}

const POW5 = [1n];

function decimalOf(abs) {
	FLOAT_BUF.setFloat64(0, abs);
	const bits = FLOAT_BUF.getBigUint64(0);
	const biased = Number((bits >> 52n) & 0x7ffn);
	const frac = bits & 0xfffffffffffffn;
	let mant;
	let exp2;
	if (biased === 0) {
		mant = frac;
		exp2 = -1074;
	} else {
		mant = (1n << 52n) | frac;
		exp2 = biased - 1075;
	}
	if (exp2 >= 0) {
		const digits = (mant << BigInt(exp2)).toString();
		return [digits, digits.length];
	}
	const k = -exp2;
	let v = POW5[POW5.length - 1];
	for (let n = POW5.length; n <= k; n++) {
		v *= 5n;
		POW5[n] = v;
	}
	const digits = (mant * POW5[k]).toString();
	return [digits, digits.length - k];
}

function trimZeros(digits) {
	let end = digits.length;
	while (end > 1 && digits[end - 1] === "0") end--;
	return end === digits.length ? digits : digits.slice(0, end);
}

function roundTiesEven(digits, decpt, ndigit) {
	// php's (string) cast rounds a trailing 5 to even
	if (digits.length <= ndigit) return [trimZeros(digits), decpt];
	const cut = digits[ndigit];
	let keep = digits.slice(0, ndigit);
	let up = cut > "5";
	if (cut === "5") {
		let i = ndigit + 1;
		while (i < digits.length && digits[i] === "0") i++;
		up = i < digits.length || (keep.charCodeAt(ndigit - 1) & 1) === 1;
	}
	if (up) {
		const chars = keep.split("");
		let i = ndigit - 1;
		for (; i >= 0 && chars[i] === "9"; i--) chars[i] = "0";
		if (i < 0) return ["1", decpt + 1];
		chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1);
		keep = chars.join("");
	}
	return [trimZeros(keep), decpt];
}

function shortestRoundTrip(abs, digits, decpt) {
	const limit = Math.min(17, digits.length);
	for (let n = 1; n < limit; n++) {
		const rounded = roundTiesEven(digits, decpt, n);
		const [d, p] = rounded;
		if (Number(`${d}e${p - d.length}`) === abs) return rounded;
	}
	return roundTiesEven(digits, decpt, limit);
}

export function formatExpr(value, precision = 14) {
	if (value === "") return "";
	if (typeof value === "bigint") return value.toString();
	if (typeof value !== "number") {
		throw new Error("formatExpr expects a number, bigint, or an empty string.");
	}
	if (Number.isNaN(value)) return "NAN";
	if (!Number.isFinite(value)) return value > 0 ? "INF" : "-INF";
	if (value === 0) return Object.is(value, -0) ? "-0" : "0";

	const neg = value < 0;
	const abs = neg ? -value : value;
	const [rawDigits, rawDecpt] = decimalOf(abs);
	// precision 0 counts as 1 digit
	// when below 0, php's shortest form cuts off at 17
	const cutoff = precision < 0 ? 17 : precision > 0 ? precision : 1;
	const [digits, decpt] = precision < 0
		? shortestRoundTrip(abs, rawDigits, rawDecpt)
		: roundTiesEven(rawDigits, rawDecpt, cutoff);
	let out;
	// decpt < -3 is php's cutoff below 1e-4
	if ((decpt >= 0 && decpt > cutoff) || decpt < -3) {
		const exp = decpt - 1;
		const expNeg = exp < 0;
		out = `${digits[0]}.${digits.length > 1 ? digits.slice(1) : "0"}E${expNeg ? "-" : "+"}${expNeg ? -exp : exp}`;
	} else if (decpt < 0) {
		out = `0.${"0".repeat(-decpt)}${digits}`;
	} else if (digits.length > decpt) {
		out = `${digits.slice(0, decpt) || "0"}.${digits.slice(decpt)}`;
	} else {
		out = digits + "0".repeat(decpt - digits.length);
	}
	return neg ? `-${out}` : out;
}

const INT_LIMIT = 10n ** 14n;

function normalizeResult(v) {
	// a php int past 14 digits prints in full
	// unlike the same float
	return typeof v === "bigint" && v > -INT_LIMIT && v < INT_LIMIT ? Number(v) : v;
}

const MAX_STACK_SIZE = 100;

const call = (p, f) => ({
	p,           // p = precedence
	n: f.length, // n = arity
	f,           // f = operation
});
const math = (name) => {
	const fn = Math[name];
	return call(9, (x) => fn(phpAsFloat(x)));
};
const cmp = (op) => call(4, (a, b) => phpCmp(a, b, op));

const OPS = Object.assign(Object.create(null), {
	"-u": call(10, phpNeg),
	"+u": call(10, (x) => x),
	e: call(10, (a, b) => phpMul(a, typeof b === "bigint" ? phpPow(10n, b) : floatPow(10, b))),
	sin: math("sin"),
	cos: math("cos"),
	tan: math("tan"),
	asin: call(9, phpAsin),
	acos: call(9, phpAcos),
	atan: math("atan"),
	exp: call(9, (x) => floatExp(phpAsFloat(x))),
	ln: call(9, phpLn),
	abs: call(9, phpAbs),
	floor: math("floor"),
	trunc: call(9, phpTrunc),
	ceil: math("ceil"),
	not: call(9, phpNot),
	sqrt: call(9, phpSqrt),
	"^": call(8, phpPow),
	"*": call(7, phpMul),
	"/": call(7, phpDiv),
	mod: call(7, phpMod),
	fmod: call(7, phpFmod),
	"+": call(6, phpAdd),
	"-": call(6, phpSub),
	round: call(5, phpRound),
	"=": cmp("="),
	"<": cmp("<"),
	">": cmp(">"),
	"<=": cmp("<="),
	">=": cmp(">="),
	"<>": cmp("<>"),
	and: call(3, phpAnd),
	or: call(2, phpOr),
	"(": { p: -1 },
});

const NON_ASCII = /[^\x00-\x7f]/;
const UNESCAPE = { "&lt;": "<", "&gt;": ">", "&minus;": "-", "−": "-" };

function htmlspecialchars(s) {
	return s
		.toWellFormed()
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#039;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

function quotedChar(code) {
	// as in mediawiki's Validator::cleanUp
	const ch = String.fromCodePoint(code);
	if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(ch)) return "\ufffd";
	return /\p{M}/u.test(ch) ? "\u25cc" : ch;
}

function unescapeExpr(expr) {
	return expr.replace(/&lt;|&gt;|&minus;|−/g, (m) => UNESCAPE[m]);
}

function isWhite(ch) {
	return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function isNumberChar(ch) {
	return (ch >= "0" && ch <= "9") || ch === ".";
}

function isAlpha(ch) {
	return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z");
}

function doOperation(op, vals) {
	const o = OPS[op];
	if (vals.length < o.n) {
		const name = op === "-u" || op === "+u" ? op[0] : op;
		throw new Error(`Expression error: Missing operand for ${name}.`);
	}
	if (o.n === 1) {
		vals.push(o.f(vals.pop()));
	} else {
		const b = vals.pop();
		vals.push(o.f(vals.pop(), b));
	}
}

function doExpression(expr) {
	const vals = [];
	const operators = [];

	// wikitext is always NFC
	if (NON_ASCII.test(expr)) expr = expr.toWellFormed().normalize("NFC");
	expr = unescapeExpr(expr);

	let p = 0;
	const end = expr.length;
	let expecting = "expression";
	let name = "";
	let op = null;

	while (p < end) {
		if (vals.length > MAX_STACK_SIZE || operators.length > MAX_STACK_SIZE) {
			throw new Error("Expression error: Stack exhausted.");
		}

		const char = expr[p];

		if (isWhite(char)) {
			p++;
			while (p < end && isWhite(expr[p])) p++;
			continue;
		} else if (isNumberChar(char)) {
			if (expecting !== "expression") {
				throw new Error("Expression error: Unexpected number.");
			}
			const start = p;
			while (p < end && isNumberChar(expr[p])) p++;
			const num = phpParseNumber(expr.slice(start, p));
			vals.push(num);
			expecting = "operator";
			continue;
		} else if (isAlpha(char)) {
			const start = p;
			while (p < end && isAlpha(expr[p])) p++;
			const word = expr.slice(start, p).toLowerCase();
			if (word === "pi") {
				if (expecting !== "expression") {
					throw new Error("Expression error: Unexpected number.");
				}
				vals.push(Math.PI);
				expecting = "operator";
				continue;
			}
			op = word === "div" ? "/" : word;
			const o = OPS[op];
			if (!o) {
				throw new Error(`Expression error: Unrecognized word "${word}".`);
			}
			if (op === "e" && expecting === "expression") {
				vals.push(Math.E);
				expecting = "operator";
				continue;
			}
			if (o.n === 1) {
				if (expecting !== "expression") {
					throw new Error(`Expression error: Unexpected ${word} operator.`);
				}
				operators.push(op);
				continue;
			}
			name = word;
		} else if (char === "(") {
			if (expecting === "operator") {
				throw new Error("Expression error: Unexpected ( operator.");
			}
			operators.push("(");
			p += 1;
			continue;
		} else if (char === ")") {
			let lastOp = operators.at(-1);
			while (lastOp !== undefined && lastOp !== "(") {
				doOperation(lastOp, vals);
				operators.pop();
				lastOp = operators.at(-1);
			}
			if (lastOp === undefined) {
				throw new Error("Expression error: Unexpected closing bracket.");
			}
			operators.pop();
			expecting = "operator";
			p += 1;
			continue;
		} else if (char === "+" || char === "-") {
			p += 1;
			if (expecting === "expression") {
				operators.push(char + "u");
				continue;
			}
			op = char;
		} else {
			const next = expr[p + 1];
			if (char === "<" && (next === "=" || next === ">")) {
				op = char + next;
			} else if (char === ">" && next === "=") {
				op = ">=";
			} else if (char === "!" && next === "=") {
				op = "<>";
			} else if ("*/^=<>".includes(char)) {
				op = char;
			} else {
				const ch = quotedChar(expr.codePointAt(p));
				throw new Error(
					`Expression error: Unrecognized punctuation character "${ch}".`,
				);
			}
			name = op === "<>" ? char + next : op;
			p += name.length;
		}

		if (expecting === "expression") {
			throw new Error(`Expression error: Unexpected ${name} operator.`);
		}
		const prec = OPS[op].p;
		let lastOp = operators.at(-1);
		while (lastOp !== undefined && prec <= OPS[lastOp].p) {
			doOperation(lastOp, vals);
			operators.pop();
			lastOp = operators.at(-1);
		}
		operators.push(op);
		expecting = "expression";
	}

	while (operators.length) {
		const top = operators.pop();
		if (top === "(") {
			throw new Error("Expression error: Unclosed bracket.");
		}
		doOperation(top, vals);
	}

	if (vals.length === 0) return "";
	return normalizeResult(vals[0]);
}

export function evaluateExpr(expr, { mediawikiErrors = true, onError } = {}) {
	try {
		return doExpression(expr);
	} catch (e) {
		const message = String(e.message);
		onError?.(message);
		if (!mediawikiErrors) {
			return NaN;
		}
		return `<strong class="error">${htmlspecialchars(message)}</strong>`;
	}
}
