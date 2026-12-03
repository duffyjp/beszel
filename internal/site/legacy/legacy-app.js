/*
	Beszel legacy UI - application.

	Hash-based routing (#/ and #/system/<id>), XHR polling instead of the
	realtime API, and SVG charts. Written in ES5 so Safari 12 on an iPad Air 1
	can run it. No external libraries.
*/
(function (global) {
	"use strict";

	var BZ = global.BZ;
	var api = BZ.api;

	var LIST_POLL_MS = 10000;
	var DETAIL_POLL_MS = 60000;
	var STATS_CACHE_MS = 5 * 60000;
	var MAX_STATS_POINTS = 400;
	// the 1m view is a rolling window of live samples, matching the modern UI
	var RT_MAX_POINTS = 60;
	var RT_PAINT_MS = 1000;

	var PALETTE = ["#2563c9", "#e08214", "#2fa84f", "#8e44ad", "#d43b3b", "#16a3a3", "#7f8c8d"];

	var state = {
		systems: {},
		sortKey: "name",
		sortDir: 1,
		filter: "",
		chartTime: BZ.store.get("besz-legacy-chart-time", "1h"),
		lastUpdated: 0,
		histories: {}, // system id -> { cpu: [], mem: [], disk: [] }
	};

	var timers = [];
	var rtClose = null; // open rt_metrics stream, if any
	var chartsWrap = null; // live handle so the realtime feed can repaint without a full re-render
	var rtStatusEl = null;
	var rtBuffers = {}; // system id -> rolling window of live samples

	function clearTimers() {
		for (var i = 0; i < timers.length; i++) {
			clearInterval(timers[i]);
		}
		timers = [];
		if (rtClose) {
			rtClose();
			rtClose = null;
		}
		chartsWrap = null;
		rtStatusEl = null;
	}

	function every(fn, ms) {
		timers.push(setInterval(fn, ms));
	}

	/* ---------- theme ---------- */

	function isDark() {
		return document.documentElement.className === "dark";
	}

	function toggleTheme() {
		var next = isDark() ? "" : "dark";
		document.documentElement.className = next;
		BZ.store.set("besz-legacy-theme", next === "dark" ? "dark" : "light");
		render();
	}

	/* ---------- chrome ---------- */

	function topbar(active) {
		var links = [];
		links.push(BZ.el("span", { "class": "brand" }, ["Beszel", BZ.el("span", { "class": "legacy-tag" }, "legacy UI")]));
		links.push(BZ.el("span", { "class": "spacer" }));
		links.push(
			BZ.el("a", { href: "#/", "class": active === "list" ? "on" : "" }, "Systems")
		);
		links.push(
			BZ.el("a", { href: api.base, title: "Open the modern UI (requires a newer browser)" }, "Modern UI")
		);
		links.push(BZ.el("button", { "class": "btn", onclick: toggleTheme }, isDark() ? "Light" : "Dark"));
		if (api.record) {
			links.push(
				BZ.el("button", {
					"class": "btn",
					onclick: function () {
						api.clearAuth();
						global.location.hash = "#/";
						render();
					},
				}, "Log out")
			);
		}
		return BZ.el("div", { "class": "topbar" }, [BZ.el("div", { "class": "topbar-inner" }, links)]);
	}

	function footer() {
		var info = global.BESZEL_INFO || {};
		return BZ.el("div", { "class": "footer" }, [
			"Beszel hub " + (info.HUB_VERSION || "?") + " \u00b7 legacy UI for older browsers (iOS 12 / Safari 6+)",
		]);
	}

	/* ---------- login ---------- */

	function showLogin(firstRun) {
		clearTimers();
		var app = BZ.app();
		BZ.clear(app);

		var emailInput = BZ.el("input", {
			type: "email",
			name: "email",
			placeholder: "name@example.com",
			autocomplete: "email",
			autocapitalize: "none",
			autocorrect: "off",
		});
		var passInput = BZ.el("input", {
			type: "password",
			name: "password",
			placeholder: "Password",
			autocomplete: "current-password",
		});
		var pass2Input = firstRun
			? BZ.el("input", { type: "password", name: "passwordConfirm", placeholder: "Confirm password" })
			: null;
		var errorBox = BZ.el("div", { "class": "error-box", style: "display:none" });
		var submit = BZ.el("button", { "class": "btn btn-primary", type: "submit" }, firstRun ? "Create account" : "Sign in");

		function setError(msg) {
			errorBox.textContent = msg || "";
			errorBox.style.display = msg ? "block" : "none";
		}

		var form = BZ.el("form", {
			onsubmit: function (e) {
				e.preventDefault();
				setError("");
				var email = (emailInput.value || "").replace(/^\s+|\s+$/g, "");
				var password = passInput.value || "";
				if (!email || !password) {
					setError("Please enter your email and password.");
					return;
				}
				if (firstRun && password !== (pass2Input.value || "")) {
					setError("Passwords do not match.");
					return;
				}
				submit.setAttribute("disabled", "disabled");
				var done = function (err) {
					submit.removeAttribute("disabled");
					if (err) {
						var msg = "Login failed. Please check your credentials.";
						if (err.status === 400 && err.data && err.data.message) {
							msg = err.data.message;
						} else if (err.status === 429) {
							msg = "Too many login attempts. Please wait a moment and try again.";
						} else if (err.status === 0) {
							msg = "Could not reach the hub. Please check your connection.";
						}
						setError(msg);
						return;
					}
					render();
				};
				if (firstRun) {
					api.createUser(email, password, function (err) {
						if (err) {
							done(err);
							return;
						}
						applyUserSettings(render);
					});
				} else {
					api.login(email, password, function (err) {
						if (err) {
							done(err);
							return;
						}
						applyUserSettings(render);
					});
				}
			},
		}, [
			BZ.el("label", { "for": "email" }, "Email"),
			emailInput,
			BZ.el("label", { "for": "password" }, "Password"),
			passInput,
			pass2Input,
			submit,
		]);

		var box = BZ.el("div", { "class": "login-box" }, [
			BZ.el("h1", null, "Beszel"),
			BZ.el("div", { "class": "sub" }, firstRun ? "Please create an admin account" : "Please sign in to your account"),
			errorBox,
			form,
			BZ.el("div", { "class": "login-links muted small" }, [
				"Password sign-in only. For OAuth, one-time passwords, or account management, ",
				"use the modern UI from a newer browser.",
			]),
		]);

		app.appendChild(topbar(""));
		app.appendChild(BZ.el("div", { "class": "wrap" }, [box, footer()]));
		document.title = "Login / Beszel";
	}

	function loadLogin() {
		api.firstRun(function (firstRun) {
			showLogin(firstRun);
		});
	}

	/* ---------- helpers shared by views ---------- */

	function statusClass(status) {
		if (status === "up") {
			return "dot dot-up";
		}
		if (status === "down") {
			return "dot dot-down";
		}
		if (status === "paused") {
			return "dot dot-paused";
		}
		return "dot dot-pending";
	}

	function pctCell(value, status) {
		var v = value === null || value === undefined || isNaN(value) ? 0 : value;
		var color = BZ.meterColor(v, status);
		return BZ.el("span", null, [
			BZ.el("span", { "class": "pct" }, BZ.fmtNum(v, v >= 10 ? 1 : 2) + "%"),
			BZ.el("span", { "class": "meter" }, [BZ.el("span", { style: "width:" + Math.min(100, v) + "%;background:" + color })]),
		]);
	}

	function sortValue(sys, key) {
		var info = sys.info || {};
		switch (key) {
			case "name":
				return sys.name || "";
			case "status":
				return sys.status || "";
			case "cpu":
				return info.cpu || 0;
			case "mem":
				return info.mp || 0;
			case "disk":
				return info.dp || 0;
			case "temp":
				return info.dt || 0;
			case "net":
				return info.bb || 0;
			case "uptime":
				return info.u || 0;
			case "agent":
				return info.v || "";
			default:
				return 0;
		}
	}

	function historyFor(id, key, latest) {
		var h = state.histories[id];
		if (!h) {
			h = state.histories[id] = { cpu: [], mem: [], disk: [] };
		}
		var arr = h[key];
		if (arr.length && arr[arr.length - 1] === latest) {
			return arr;
		}
		arr.push(latest);
		if (arr.length > 30) {
			arr.shift();
		}
		return arr;
	}

	/* ---------- systems list ---------- */

	var LIST_COLUMNS = [
		{ key: "name", label: "System", num: false },
		{ key: "status", label: "Status", num: false },
		{ key: "cpu", label: "CPU", num: false },
		{ key: "mem", label: "Memory", num: false },
		{ key: "disk", label: "Disk", num: false },
		{ key: "temp", label: "Temp", num: true },
		{ key: "net", label: "Net", num: true },
		{ key: "uptime", label: "Uptime", num: true },
		{ key: "agent", label: "Agent", num: true },
	];

	function listCell(sys, key) {
		var info = sys.info || {};
		switch (key) {
			case "name":
				return BZ.el("span", null, [
					BZ.el("span", { "class": statusClass(sys.status) }),
					BZ.el("strong", null, sys.name || ""),
				]);
			case "status":
				return BZ.el("span", { "class": "small" }, sys.status || "");
			case "cpu":
				var history = historyFor(sys.id, "cpu", info.cpu === undefined ? null : info.cpu);
				return BZ.el("span", null, [
					pctCell(info.cpu, sys.status),
					history.length > 1
						? BZ.el("div", null, [
								BZ.sparkline(history, BZ.meterColor(info.cpu || 0, sys.status)),
							])
						: null,
				]);
			case "mem":
				return pctCell(info.mp, sys.status);
			case "disk":
				return pctCell(info.dp, sys.status);
			case "temp":
				return info.dt ? BZ.fmtTemp(info.dt, BZ.settings.unitTemp) : "";
			case "net":
				return sys.status === "up" && info.bb !== undefined ? BZ.fmtBytes(info.bb, true) : "";
			case "uptime":
				return BZ.fmtUptime(info.u);
			case "agent":
				return info.v || "";
			default:
				return "";
		}
	}

	function renderListTable() {
		var rows = [];
		var id;
		for (id in state.systems) {
			if (state.systems.hasOwnProperty(id)) {
				rows.push(state.systems[id]);
			}
		}
		var filter = state.filter.toLowerCase();
		if (filter) {
			var filtered = [];
			for (var i = 0; i < rows.length; i++) {
				var r = rows[i];
				var hay = ((r.name || "") + " " + (r.host || "") + " " + (r.status || "")).toLowerCase();
				if (hay.indexOf(filter) !== -1) {
					filtered.push(r);
				}
			}
			rows = filtered;
		}
		rows.sort(function (a, b) {
			var av = sortValue(a, state.sortKey);
			var bv = sortValue(b, state.sortKey);
			if (av === bv) {
				return (a.name || "").localeCompare(b.name || "");
			}
			return (av > bv ? 1 : -1) * state.sortDir;
		});

		var table = BZ.el("table", { "class": "systems" });
		var thead = BZ.el("thead");
		var headRow = BZ.el("tr");
		for (var c = 0; c < LIST_COLUMNS.length; c++) {
			(function (col) {
				headRow.appendChild(
					BZ.el(
						"th",
						{
							"class": (col.num ? "num " : "") + (state.sortKey === col.key ? "sorted" : ""),
							onclick: function () {
								if (state.sortKey === col.key) {
									state.sortDir = -state.sortDir;
								} else {
									state.sortKey = col.key;
									state.sortDir = 1;
								}
								updateTable();
							},
						},
						col.label + (state.sortKey === col.key ? (state.sortDir === 1 ? " \u25b2" : " \u25bc") : "")
					)
				);
			})(LIST_COLUMNS[c]);
		}		thead.appendChild(headRow);
		table.appendChild(thead);

		var tbody = BZ.el("tbody");
		for (var j = 0; j < rows.length; j++) {
			(function (sys) {
				var tr = BZ.el("tr", {
					onclick: function () {
						global.location.hash = "#/system/" + sys.id;
					},
				});
				for (var k = 0; k < LIST_COLUMNS.length; k++) {
					var col = LIST_COLUMNS[k];
					var content = listCell(sys, col.key);
					tr.appendChild(BZ.el("td", { "class": col.num ? "num nowrap" : "" }, content));
				}
				tbody.appendChild(tr);
			})(rows[j]);
		}
		table.appendChild(tbody);
		return table;
	}

	function renderList() {
		clearTimers();
		var app = BZ.app();
		BZ.clear(app);

		var downCount = 0;
		var total = 0;
		for (var id in state.systems) {
			if (state.systems.hasOwnProperty(id)) {
				total++;
				if (state.systems[id].status === "down") {
					downCount++;
				}
			}
		}

		var filterInput = BZ.el("input", {
			type: "search",
			placeholder: "Filter systems\u2026",
			value: state.filter,
			onkeyup: function () {
				state.filter = filterInput.value || "";
				updateTable();
			},
		});

		var updatedEl = BZ.el("span", { "class": "updated" }, state.lastUpdated ? "updated " + BZ.fmtTime(state.lastUpdated) : "");

		var tools = BZ.el("div", { "class": "table-tools" }, [
			filterInput,
			BZ.el("span", { "class": "spacer" }),
			BZ.el("span", { "class": "small muted nowrap" }, total + " systems" + (downCount ? " \u00b7 " + downCount + " down" : "")),
			updatedEl,
		]);

		var body = BZ.el("div", { "class": "card" }, [renderListTable()]);
		if (!total) {
			body = BZ.el("div", { "class": "card" }, [
				BZ.el("div", { "class": "card-body" }, "No systems are being monitored yet. Add one from the modern UI."),
			]);
		}

		app.appendChild(topbar("list"));
		app.appendChild(
			BZ.el("div", { "class": "wrap" }, [
				tools,
				body,
				footer(),
			])
		);
		document.title = "All Systems / Beszel";

		// only the table is re-rendered on a poll so the filter input keeps focus
		every(function () {
			refreshList(true);
		}, LIST_POLL_MS);
	}

	/** Swap the table in place (keeps the filter input focused). */
	function updateTable() {
		var table = BZ.$("table.systems");
		if (!table) {
			return false;
		}
		table.parentNode.replaceChild(renderListTable(), table);
		return true;
	}

	function refreshList(onlyTable) {
		api.systems(function (err, items) {
			if (err && err.status === 401) {
				loadLogin();
				return;
			}
			if (!err) {
				var next = {};
				for (var i = 0; i < items.length; i++) {
					next[items[i].id] = items[i];
				}
				state.systems = next;
				state.lastUpdated = Date.now();
			}
			if (onlyTable && updateTable()) {
				return;
			}
			renderList();
		});
	}

	/* ---------- system detail ---------- */

	var statsCache = {}; // `${id}_${chartTime}` -> [{t, stats}]

	function cacheKey(id, chartTime) {
		return id + "_" + chartTime;
	}

	function pointsFrom(records, getter) {
		var pts = [];
		for (var i = 0; i < records.length; i++) {
			var rec = records[i];
			var t = BZ.parsePbDate(rec.created);
			if (!t) {
				continue;
			}
			pts.push([t, getter(rec.stats)]);
		}
		return pts;
	}

	function memUsedBytes(stats) {
		if (stats.mem && stats.mem.length >= 2) {
			return stats.mem[1];
		}
		if (stats.mu !== undefined) {
			return stats.mu * 1000 * 1000 * 1000; // deprecated GB field
		}
		return null;
	}

	function swapUsedBytes(stats) {
		if (stats.swap && stats.swap.length >= 2) {
			return stats.swap[1];
		}
		if (stats.su !== undefined) {
			return stats.su * 1000 * 1000 * 1000;
		}
		return null;
	}

	function netBytes(stats, which) {
		if (stats.b && stats.b.length >= 2) {
			return stats.b[which];
		}
		var mb = which === 0 ? stats.ns : stats.nr;
		return mb === undefined ? null : mb * 1024 * 1024;
	}

	function efsPercent(stats, fsName) {
		var fs = stats && stats.efs ? stats.efs[fsName] : null;
		if (!fs) {
			return null;
		}
		if (fs.dp !== undefined && fs.dp !== null) {
			return fs.dp;
		}
		if (fs.d && fs.du !== undefined) {
			return (fs.du / fs.d) * 100;
		}
		return null;
	}

	function chartCard(title, series, opts) {
		opts = opts || {};
		var latest = "";
		for (var i = 0; i < series.length; i++) {
			var pts = series[i].points;
			for (var j = pts.length - 1; j >= 0; j--) {
				if (pts[j][1] !== null && pts[j][1] !== undefined) {
					latest += (latest ? " \u00b7 " : "") + (series.length > 1 ? series[i].name + " " : "") + (opts.valueFormat || opts.yFormat || BZ.fmtNum)(pts[j][1]);
					break;
				}
			}
		}
		var legendItems = [];
		if (series.length > 1) {
			for (var k = 0; k < series.length; k++) {
				legendItems.push(
					BZ.el("span", { "class": "key" }, [
						BZ.el("span", { "class": "swatch", style: "background:" + series[k].color }),
						series[k].name,
					])
				);
			}
		}
		return BZ.el("div", { "class": "card chart-half" }, [
			BZ.el("div", { "class": "card-head" }, [
				BZ.el("span", { "class": "title" }, title),
				BZ.el("span", { "class": "value" }, latest),
			]),
			BZ.el("div", { "class": "card-body" }, [
				BZ.chart({
					series: series,
					yMax: opts.yMax,
					yFormat: opts.yFormat,
					xFormat: function (ms) {
						return BZ.fmtAxisTime(ms, BZ.chartTimeData[state.chartTime]);
					},
					height: opts.height,
				}),
			]),
			legendItems.length ? BZ.el("div", { "class": "legend" }, legendItems) : null,
		]);
	}

	function buildCharts(records) {
		var pctFormat = function (v) { return Math.round(v) + "%"; };
		var bytesFormat = function (v) { return BZ.fmtBytes(v); };
		var loadFormat = function (v) { return BZ.fmtNum(v, 1); };

		var cpu = chartCard("CPU", [{ name: "CPU", color: PALETTE[0], area: true, points: pointsFrom(records, function (s) { return s.cpu; }) }], {
			yMax: 100,
			yFormat: pctFormat,
			valueFormat: function (v) { return BZ.fmtNum(v, 1) + "%"; },
		});

		var memSeries = [
			{ name: "Memory", color: PALETTE[0], area: true, points: pointsFrom(records, memUsedBytes) },
			{ name: "Swap", color: PALETTE[1], points: pointsFrom(records, swapUsedBytes) },
		];
		var memHasSwap = false;
		for (var q = 0; q < memSeries[1].points.length; q++) {
			if (memSeries[1].points[q][1]) {
				memHasSwap = true;
				break;
			}
		}
		var mem = chartCard("Memory", memHasSwap ? memSeries : [memSeries[0]], {
			yFormat: bytesFormat,
			valueFormat: bytesFormat,
		});

		// disk: root + up to 3 extra filesystems
		var diskSeries = [{ name: "Root", color: PALETTE[0], area: true, points: pointsFrom(records, function (s) { return s.dp; }) }];
		var extraNames = {};
		for (var e = 0; e < records.length; e++) {
			var efs = records[e].stats && records[e].stats.efs;
			for (var name in efs) {
				if (efs.hasOwnProperty(name)) {
					extraNames[name] = true;
				}
			}
		}
		var names = [];
		for (var n in extraNames) {
			if (extraNames.hasOwnProperty(n)) {
				names.push(n);
			}
		}
		names.sort();
		for (var x = 0; x < names.length && x < 3; x++) {
			(function (fsName, idx) {
				diskSeries.push({
					name: fsName,
					color: PALETTE[(idx + 1) % PALETTE.length],
					points: pointsFrom(records, function (s) {
						return efsPercent(s, fsName);
					}),
				});
			})(names[x], x);
		}
		var disk = chartCard("Disk", diskSeries, {
			yMax: 100,
			yFormat: pctFormat,
			valueFormat: function (v) { return BZ.fmtNum(v, 1) + "%"; },
		});

		var net = chartCard("Network", [
			{ name: "Received", color: PALETTE[0], area: true, points: pointsFrom(records, function (s) { return netBytes(s, 1); }) },
			{ name: "Sent", color: PALETTE[1], points: pointsFrom(records, function (s) { return netBytes(s, 0); }) },
		], { yFormat: bytesFormat, valueFormat: function (v) { return BZ.fmtBytes(v, true); } });

		var dio = chartCard("Disk I/O", [
			{ name: "Read", color: PALETTE[0], area: true, points: pointsFrom(records, function (s) { return s.dio ? s.dio[0] : null; }) },
			{ name: "Write", color: PALETTE[1], points: pointsFrom(records, function (s) { return s.dio ? s.dio[1] : null; }) },
		], { yFormat: bytesFormat, valueFormat: function (v) { return BZ.fmtBytes(v, true); } });

		var load = chartCard("Load Average", [
			{ name: "1 min", color: PALETTE[0], area: true, points: pointsFrom(records, function (s) { return s.la ? s.la[0] : null; }) },
			{ name: "5 min", color: PALETTE[1], points: pointsFrom(records, function (s) { return s.la ? s.la[1] : null; }) },
			{ name: "15 min", color: PALETTE[2], points: pointsFrom(records, function (s) { return s.la ? s.la[2] : null; }) },
		], { yFormat: loadFormat, valueFormat: function (v) { return BZ.fmtNum(v, 2); } });

		// GPU: single line for the busiest GPU
		var hasGpu = false;
		for (var g = 0; g < records.length && !hasGpu; g++) {
			if (records[g].stats && records[g].stats.g) {
				for (var gid in records[g].stats.g) {
					if (records[g].stats.g.hasOwnProperty(gid)) {
						hasGpu = true;
						break;
					}
				}
			}
		}
		var gpu = null;
		if (hasGpu) {
			gpu = chartCard("GPU", [{
				name: "GPU",
				color: PALETTE[3],
				area: true,
				points: pointsFrom(records, function (s) {
					if (!s.g) {
						return null;
					}
					var max = null;
					for (var id in s.g) {
						if (s.g.hasOwnProperty(id) && s.g[id].u !== undefined && (max === null || s.g[id].u > max)) {
							max = s.g[id].u;
						}
					}
					return max;
				}),
			}], { yMax: 100, yFormat: pctFormat, valueFormat: function (v) { return BZ.fmtNum(v, 1) + "%"; } });
		}

		var charts = [cpu, mem, disk, net, dio, load];
		if (gpu) {
			charts.push(gpu);
		}
		return charts;
	}

	function infoBar(sys, details) {
		var info = sys.info || {};
		var rows = [];
		function add(k, v) {
			if (v === null || v === undefined || v === "") {
				return;
			}
			rows.push(BZ.el("span", { "class": "row" }, [BZ.el("span", { "class": "k" }, k), String(v)]));
		}
		add("hostname", details.hostname || info.h);
		add("kernel", details.kernel || info.k);
		add("os", details.os_name || details.os);
		add("cpu", details.cpu || info.m);
		add("cores", details.cores || info.c);
		add("threads", details.threads || info.t);
		add("memory", details.memory ? BZ.fmtBytes(details.memory) : null);
		add("uptime", BZ.fmtUptime(info.u));
		add("agent", info.v);
		return BZ.el("div", { "class": "card" }, [BZ.el("div", { "class": "card-body info-grid" }, rows)]);
	}

	function containersCard(items) {
		if (!items || !items.length || !items[0].stats || !items[0].stats.length) {
			return null;
		}
		var stats = items[0].stats;
		stats.sort(function (a, b) {
			return (b.c || 0) - (a.c || 0);
		});
		var table = BZ.el("table", { "class": "simple" });
		var head = BZ.el("tr", null, [
			BZ.el("th", null, "Container"),
			BZ.el("th", { "class": "num" }, "CPU"),
			BZ.el("th", { "class": "num" }, "Memory"),
			BZ.el("th", { "class": "num" }, "Net \u2193"),
			BZ.el("th", { "class": "num" }, "Net \u2191"),
		]);
		var tbody = BZ.el("tbody");
		for (var i = 0; i < stats.length; i++) {
			var c = stats[i];
			tbody.appendChild(
				BZ.el("tr", null, [
					BZ.el("td", null, c.n || ""),
					BZ.el("td", { "class": "num" }, BZ.fmtNum(c.c, 1) + "%"),
					BZ.el("td", { "class": "num" }, BZ.fmtBytes((c.m || 0) * 1024 * 1024)),
					BZ.el("td", { "class": "num" }, c.b ? BZ.fmtBytes(c.b[1], true) : c.nr !== undefined ? BZ.fmtBytes(c.nr * 1024 * 1024, true) : ""),
					BZ.el("td", { "class": "num" }, c.b ? BZ.fmtBytes(c.b[0], true) : c.ns !== undefined ? BZ.fmtBytes(c.ns * 1024 * 1024, true) : ""),
				])
			);
		}
		table.appendChild(BZ.el("thead", null, [head]));
		table.appendChild(tbody);
		return BZ.el("div", { "class": "card" }, [
			BZ.el("div", { "class": "card-head" }, [BZ.el("span", { "class": "title" }, "Containers")]),
			BZ.el("div", { "class": "card-body" }, [table]),
		]);
	}

	/**
	 * The live 1m view needs a reachable system and an agent new enough to
	 * stream. The agent check mirrors the modern UI, which compares the minor
	 * component only (internal/site/src/components/routes/system/use-system-data.ts).
	 */
	function rtAvailable(sys) {
		var def = BZ.chartTimeData["1m"];
		if (!def || !def.rt || typeof global.EventSource !== "function") {
			return false;
		}
		if (sys.status !== "up") {
			return false;
		}
		return BZ.parseSemVer((sys.info && sys.info.v) || "0.0.0")[1] >= def.minAgentMinor;
	}

	/** Repaint only the chart cards, so the live feed doesn't rebuild the page. */
	function setCharts(records) {
		if (!chartsWrap) {
			return;
		}
		BZ.clear(chartsWrap);
		var charts = buildCharts(records);
		for (var i = 0; i < charts.length; i++) {
			chartsWrap.appendChild(charts[i]);
		}
	}

	function setRtStatus(text) {
		if (!rtStatusEl) {
			return;
		}
		BZ.clear(rtStatusEl);
		rtStatusEl.appendChild(document.createTextNode(text));
	}

	function renderDetail(sys, records, details, containers) {
		var app = BZ.app();
		BZ.clear(app);

		var info = sys.info || {};
		var head = BZ.el("div", { "class": "sys-head" }, [
			BZ.el("span", { "class": statusClass(sys.status) }),
			BZ.el("h1", null, sys.name || ""),
			BZ.el("span", { "class": "spacer" }),
			BZ.el("a", { "class": "btn", href: "#/" }, "All systems"),
		]);

		var timeButtons = [];
		for (var key in BZ.chartTimeData) {
			if (!BZ.chartTimeData.hasOwnProperty(key)) {
				continue;
			}
			// the live view only makes sense for a reachable system on a new agent
			if (BZ.chartTimeData[key].rt && !rtAvailable(sys)) {
				continue;
			}
			(function (t) {
				timeButtons.push(
					BZ.el(
						"button",
						{
							"class": "btn" + (state.chartTime === t ? " on" : ""),
							onclick: function () {
								state.chartTime = t;
								BZ.store.set("besz-legacy-chart-time", t);
								// go back through loadDetail so the stream starts or stops
								loadDetail(sys.id);
							},
						},
						t
					)
				);
			})(key);
		}

		if (BZ.chartTimeData[state.chartTime] && BZ.chartTimeData[state.chartTime].rt) {
			rtStatusEl = BZ.el("span", { "class": "rt-status" }, "connecting\u2026");
			timeButtons.push(rtStatusEl);
		}

		chartsWrap = BZ.el("div", { "class": "charts" }, buildCharts(records));

		app.appendChild(topbar(""));
		app.appendChild(
			BZ.el("div", { "class": "wrap" }, [
				head,
				infoBar(sys, details || {}),
				BZ.el("div", { "class": "time-select" }, timeButtons),
				chartsWrap,
				containersCard(containers),
				footer(),
			])
		);
		document.title = (sys.name || "System") + " / Beszel";
	}

	function loadDetail(id) {
		clearTimers();
		var app = BZ.app();
		BZ.clear(app);
		app.appendChild(topbar(""));
		app.appendChild(BZ.el("div", { "class": "wrap" }, [BZ.el("div", { "class": "loading" }, "Loading system\u2026")]));

		var sys = state.systems[id];
		if (!sys) {
			api.records("systems", { filter: 'id="' + id + '"', fields: "id,name,host,port,status,info,updated" }, function (err, items) {
				if (err || !items.length) {
					BZ.clear(app);
					app.appendChild(topbar(""));
					app.appendChild(BZ.el("div", { "class": "wrap" }, [
						BZ.el("div", { "class": "error-box" }, "System not found."),
						BZ.el("a", { "class": "btn", href: "#/" }, "Back to systems"),
					]));
					return;
				}
				state.systems[id] = items[0];
				loadDetail(id);
			});
			return;
		}

		var cfg = BZ.chartTimeData[state.chartTime] || BZ.chartTimeData["1h"];
		if (cfg.rt && !rtAvailable(sys)) {
			// system went down, or its agent is too old to stream
			state.chartTime = "1h";
			cfg = BZ.chartTimeData["1h"];
		}

		var rtRecords = cfg.rt ? rtBuffers[id] || (rtBuffers[id] = []) : null;

		var doLoad = function () {
			var sysNow = state.systems[id];
			var key = cacheKey(id, state.chartTime);
			var cached = statsCache[key];
			// stats fetches are incremental (only points newer than the cache), so
			// the cache only needs to last one poll tick
			var cacheMs = Math.min(STATS_CACHE_MS, cfg.pollMs || DETAIL_POLL_MS);
			var doFetch = !cached || !cached.length || Date.now() - cached.lastFetch > cacheMs;

			var statsTask = function (next) {
				// the live view is fed by the stream, not by system_stats
				if (cfg.rt) {
					next(null, rtRecords);
					return;
				}
				if (!doFetch) {
					next(null, cached.records);
					return;
				}
				var after = cached && cached.records.length ? cached.records[cached.records.length - 1].created : null;
				api.stats("system_stats", id, state.chartTime, after, function (err, items) {
					if (err) {
						next(err);
						return;
					}
					var merged = cached && after ? cached.records.concat(items) : items;
					if (merged.length > MAX_STATS_POINTS) {
						merged = merged.slice(merged.length - MAX_STATS_POINTS);
					}
					statsCache[key] = { records: merged, lastFetch: Date.now() };
					next(null, merged);
				});
			};

			var detailsTask = function (next) {
				// older agents have no system_details record; fall back to info
				if (sysNow.info && sysNow.info.m) {
					next(null, {});
					return;
				}
				BZ.request("GET", "api/collections/system_details/records/" + encodeURIComponent(id) + "?fields=hostname,kernel,cores,threads,sockets,cpu,os,os_name,memory,podman", null, function (err, data) {
					next(null, err ? {} : data || {});
				});
			};

			var containersTask = function (next) {
				api.latestContainers(id, function (err, items) {
					next(null, err ? [] : items);
				});
			};

			BZ.run([statsTask, detailsTask, containersTask], function (results) {
				renderDetail(sysNow, results[0] || [], results[1] || {}, results[2] || []);
			}, function (err) {
				if (err && err.status === 401) {
					loadLogin();
					return;
				}
				renderDetail(sysNow, (statsCache[key] || {}).records || [], {}, []);
			});
		};

		doLoad();

		if (cfg.rt) {
			var lastPaint = 0;
			rtClose = api.realtime(
				id,
				function (payload) {
					var now = Date.now();
					rtRecords.push({ created: now, stats: payload.stats });
					// rolling window, oldest first
					while (
						rtRecords.length > RT_MAX_POINTS ||
						(rtRecords.length && now - rtRecords[0].created > cfg.offsetMs)
					) {
						rtRecords.shift();
					}
					if (now - lastPaint < RT_PAINT_MS) {
						return;
					}
					lastPaint = now;
					setCharts(rtRecords);
				},
				function (status, err) {
					if (status === "open") {
						setRtStatus("live");
					} else if (status === "retrying") {
						setRtStatus("reconnecting\u2026");
					} else {
						setRtStatus("stream failed" + (err && err.status ? " (" + err.status + ")" : ""));
					}
				}
			);
			if (!rtClose) {
				setRtStatus("this browser cannot stream live data");
			}
			return;
		}

		every(doLoad, cfg.pollMs || DETAIL_POLL_MS);
	}

	/**
	 * Pull the few dashboard preferences the legacy UI honours from the hub's
	 * user_settings record. unitTemp is the numeric Unit enum (0 = C, 1 = F).
	 */
	function applyUserSettings(done) {
		api.records("user_settings", { fields: "settings", perPage: 1 }, function (err, items) {
			if (!err && items.length && items[0].settings) {
				var s = items[0].settings;
				BZ.settings.unitTemp = s.unitTemp === 1 ? "f" : "c";
				if (typeof s.colorWarn === "number") {
					BZ.settings.colorWarn = s.colorWarn;
				}
				if (typeof s.colorCrit === "number") {
					BZ.settings.colorCrit = s.colorCrit;
				}
				if (s.chartTime && BZ.chartTimeData[s.chartTime] && !BZ.store.get("besz-legacy-chart-time", "")) {
					state.chartTime = s.chartTime;
				}
			}
			done();
		});
	}

	/* ---------- router ---------- */

	function render() {
		clearTimers();
		var hash = global.location.hash || "#/";
		var match = /^#\/system\/([A-Za-z0-9_\-]+)/.exec(hash);
		if (match) {
			loadDetail(match[1]);
			return;
		}
		if (!api.token) {
			loadLogin();
			return;
		}
		renderList();
		refreshList(true);
	}

	function boot() {
		global.addEventListener("hashchange", render, false);
		var vis = "visibilitychange";
		if (document.webkitHidden !== undefined) {
			vis = "webkitvisibilitychange";
		}
		document.addEventListener(
			vis,
			function () {
				var hidden = document.hidden !== undefined ? document.hidden : document.webkitHidden;
				if (!hidden) {
					render();
				}
			},
			false
		);

		if (!api.token) {
			loadLogin();
			return;
		}
		// verify the stored token; falls back to the login form when rejected
		api.systems(function (err) {
			if (err && (err.status === 401 || err.status === 403)) {
				loadLogin();
				return;
			}
			applyUserSettings(render);
		});
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", boot, false);
	} else {
		boot();
	}
})(window);
