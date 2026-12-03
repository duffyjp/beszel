/*
	Beszel legacy UI - shared helpers.

	ES5 only (no arrow functions, template literals, let/const, Promise,
	fetch, Object.assign, Array.isArray edge cases, etc.) so that Safari on
	iOS 12.5.8 can run it. Everything hangs off the global `BZ` namespace.
*/
(function (global) {
	"use strict";

	var BZ = (global.BZ = global.BZ || {});

	/* ---------- tiny async helper (Promise replacement) ---------- */

	/**
	 * run(tasks, onDone, onError)
	 * tasks: array of functions taking a `next(err, result)` continuation.
	 * Results are delivered to onDone in task order.
	 */
	BZ.run = function (tasks, onDone, onError) {
		var results = [];
		var i = 0;
		function fail(err) {
			if (onError) {
				onError(err);
			} else if (global.console) {
				console.log("beszel legacy:", err);
			}
		}
		function step() {
			if (i >= tasks.length) {
				onDone(results);
				return;
			}
			var index = i++;
			var settled = false;
			tasks[index](function (err, res) {
				if (settled) {
					return;
				}
				settled = true;
				if (err) {
					fail(err);
					return;
				}
				results[index] = res;
				step();
			});
		}
		step();
	};

	/* ---------- dom ---------- */

	BZ.el = function (tag, attrs, children) {
		var node = document.createElement(tag);
		if (attrs) {
			for (var k in attrs) {
				if (!attrs.hasOwnProperty(k)) {
					continue;
				}
				var v = attrs[k];
				if (v === null || v === undefined) {
					continue;
				}
				if (k === "class") {
					node.className = v;
				} else if (k === "text") {
					node.textContent = v;
				} else if (k === "html") {
					node.innerHTML = v;
				} else if (k.indexOf("on") === 0) {
					node.addEventListener(k.slice(2), v, false);
				} else {
					node.setAttribute(k, v);
				}
			}
		}
		BZ.append(node, children);
		return node;
	};

	/** Append a string, number, node, falsy value, or an array of those. */
	BZ.append = function (node, children) {
		if (children === null || children === undefined || children === false) {
			return;
		}
		if (typeof children === "string" || typeof children === "number") {
			node.appendChild(document.createTextNode(String(children)));
			return;
		}
		if (children.nodeType) {
			node.appendChild(children);
			return;
		}
		for (var i = 0; i < children.length; i++) {
			BZ.append(node, children[i]);
		}
	};

	BZ.clear = function (node) {
		while (node.firstChild) {
			node.removeChild(node.firstChild);
		}
	};

	BZ.$ = function (sel) {
		return document.querySelector(sel);
	};

	BZ.app = function () {
		return document.getElementById("app");
	};

	/* ---------- storage ---------- */

	BZ.store = {
		get: function (key, fallback) {
			try {
				var v = localStorage.getItem(key);
				return v === null || v === undefined ? fallback : v;
			} catch (e) {
				return fallback;
			}
		},
		set: function (key, value) {
			try {
				localStorage.setItem(key, value);
			} catch (e) {}
		},
		remove: function (key) {
			try {
				localStorage.removeItem(key);
			} catch (e) {}
		},
	};

	/* ---------- dates / numbers ---------- */

	/**
	 * PocketBase autodate strings are "2006-01-02 15:04:05.000Z" (UTC).
	 * iOS 12's Date constructor does not accept that shape, so parse by hand.
	 */
	BZ.parsePbDate = function (str) {
		if (typeof str === "number") {
			return str;
		}
		if (!str) {
			return 0;
		}
		var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(str);
		if (!m) {
			var d = new Date(str);
			var t = d.getTime();
			return isNaN(t) ? 0 : t;
		}
		var ms = Date.UTC(
			+m[1],
			+m[2] - 1,
			+m[3],
			+m[4],
			+m[5],
			+m[6],
			m[7] ? +(m[7] + "00").slice(0, 3) : 0
		);
		if (m[8] && m[8] !== "Z") {
			var off = m[8].replace(":", "");
			var sign = off.charAt(0) === "-" ? -1 : 1;
			var offMin = sign * (parseInt(off.slice(1, 3), 10) * 60 + parseInt(off.slice(3, 5), 10));
			ms -= offMin * 60000;
		}
		return ms;
	};

	function pad2(n) {
		return (n < 10 ? "0" : "") + n;
	}

	BZ.fmtTime = function (ms) {
		var d = new Date(ms);
		return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
	};

	BZ.fmtDateTime = function (ms) {
		var d = new Date(ms);
		return d.getMonth() + 1 + "/" + d.getDate() + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
	};

	BZ.fmtTimeSeconds = function (ms) {
		var d = new Date(ms);
		return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
	};

	/** Chart x-axis label: time of day for short ranges, date for long ones. */
	BZ.fmtAxisTime = function (ms, cfg) {
		if (cfg && cfg.axisSeconds) {
			return BZ.fmtTimeSeconds(ms);
		}
		return cfg && cfg.axisDate ? BZ.fmtDateTime(ms) : BZ.fmtTime(ms);
	};

	BZ.fmtUptime = function (seconds) {
		if (!seconds) {
			return "";
		}
		var d = Math.floor(seconds / 86400);
		var h = Math.floor((seconds % 86400) / 3600);
		var m = Math.floor((seconds % 3600) / 60);
		if (d > 0) {
			return d + "d " + h + "h";
		}
		if (h > 0) {
			return h + "h " + m + "m";
		}
		return m + "m";
	};

	BZ.fmtNum = function (value, decimals) {
		if (value === null || value === undefined || isNaN(value)) {
			return "";
		}
		var p = Math.pow(10, decimals === undefined ? 1 : decimals);
		return String(Math.round(value * p) / p);
	};

	/** Format a byte count (bytes/s or bytes) using binary units. */
	BZ.fmtBytes = function (value, perSecond) {
		if (value === null || value === undefined || isNaN(value)) {
			return "";
		}
		var units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
		var v = value;
		var i = 0;
		while (v >= 1024 && i < units.length - 1) {
			v /= 1024;
			i++;
		}
		var text = BZ.fmtNum(v, v >= 100 ? 0 : v >= 10 ? 1 : 2) + " " + units[i];
		return perSecond ? text + "/s" : text;
	};

	BZ.fmtTemp = function (celsius, unit) {
		if (celsius === null || celsius === undefined || isNaN(celsius)) {
			return "";
		}
		if (unit === "f") {
			return BZ.fmtNum(celsius * 1.8 + 32, 0) + " \u00b0F";
		}
		return BZ.fmtNum(celsius, 0) + " \u00b0C";
	};

	/** "1.2.3" -> [1,2,3] for version comparisons. */
	BZ.parseSemVer = function (v) {
		if (!v) {
			return [0, 0, 0];
		}
		var m = /(\d+)\.(\d+)\.(\d+)/.exec(v);
		if (!m) {
			return [0, 0, 0];
		}
		return [+m[1], +m[2], +m[3]];
	};

	/* ---------- misc ---------- */

	/**
	 * Chart period -> stored rollup type and lookback. Must stay in sync with
	 * chartTimeData in the modern UI (internal/site/src/lib/utils.ts).
	 *
	 * "1m" is different: the hub has no per-second rollups, so the modern UI
	 * builds that view from the rt_metrics realtime stream. We do the same over
	 * Server-Sent Events (rt: true) instead of reading system_stats.
	 */
	BZ.chartTimeData = {
		"1m": { type: "1m", offsetMs: 60000, axisSeconds: true, rt: true, pollMs: 5000, minAgentMinor: 13 },
		"1h": { type: "1m", offsetMs: 3600000, pollMs: 30000 },
		"12h": { type: "10m", offsetMs: 12 * 3600000, pollMs: 60000 },
		"24h": { type: "20m", offsetMs: 24 * 3600000, pollMs: 60000 },
		"1w": { type: "120m", offsetMs: 7 * 24 * 3600000, axisDate: true, pollMs: 300000 },
		"30d": { type: "480m", offsetMs: 30 * 24 * 3600000, axisDate: true, pollMs: 300000 },
	};

	BZ.settings = {
		unitTemp: "c",
		colorWarn: 65,
		colorCrit: 90,
	};
})(window);
