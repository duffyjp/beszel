/*
	Beszel legacy UI - PocketBase REST client.

	XHR only: iOS 12 has no fetch(). The realtime API in this PocketBase
	version is Server-Sent Events based, which iOS 12 also lacks, so the
	legacy UI polls the REST endpoints instead.
*/
(function (global) {
	"use strict";

	var BZ = (global.BZ = global.BZ || {});

	var info = global.BESZEL_INFO || {};
	var base = info.BASE_PATH || "/";
	if (base.charAt(base.length - 1) !== "/") {
		base += "/";
	}

	var TOKEN_KEY = "besz-legacy-token";
	var RECORD_KEY = "besz-legacy-record";

	var api = (BZ.api = {
		base: base,
		token: BZ.store.get(TOKEN_KEY, ""),
		record: null,
	});

	try {
		api.record = JSON.parse(BZ.store.get(RECORD_KEY, "null"));
	} catch (e) {
		api.record = null;
	}

	api.setAuth = function (token, record) {
		api.token = token || "";
		api.record = record || null;
		BZ.store.set(TOKEN_KEY, api.token);
		BZ.store.set(RECORD_KEY, api.record ? JSON.stringify(api.record) : "");
	};

	api.clearAuth = function () {
		api.token = "";
		api.record = null;
		BZ.store.remove(TOKEN_KEY);
		BZ.store.remove(RECORD_KEY);
	};

	/** Raw XHR JSON request. cb(err, data, xhr) */
	function request(method, path, body, cb, retryAuth) {
		var xhr = new XMLHttpRequest();
		xhr.open(method, api.base + path.replace(/^\//, ""), true);
		xhr.setRequestHeader("Accept", "application/json");
		if (api.token) {
			xhr.setRequestHeader("Authorization", api.token);
		}
		if (body !== null && body !== undefined) {
			xhr.setRequestHeader("Content-Type", "application/json");
		}
		xhr.onreadystatechange = function () {
			if (xhr.readyState !== 4) {
				return;
			}
			var data = null;
			if (xhr.responseText) {
				try {
					data = JSON.parse(xhr.responseText);
				} catch (e) {
					data = null;
				}
			}
			if (xhr.status >= 200 && xhr.status < 300) {
				cb(null, data, xhr);
				return;
			}
			// expired JWT: try one refresh, then retry the original request once
			if ((xhr.status === 401 || xhr.status === 403) && !retryAuth && api.token && path.indexOf("auth-refresh") === -1) {
				api.refreshAuth(function (ok) {
					if (ok) {
						request(method, path, body, cb, true);
					} else {
						api.clearAuth();
						cb({ status: xhr.status, data: data, aborted: false }, null, xhr);
					}
				});
				return;
			}
			cb({ status: xhr.status, data: data, aborted: false }, null, xhr);
		};
		xhr.onerror = function () {
			cb({ status: 0, data: null, aborted: true }, null, xhr);
		};
		xhr.send(body === null || body === undefined ? null : JSON.stringify(body));
	}

	BZ.request = request;

	/* ---------- auth ---------- */

	api.firstRun = function (cb) {
		request("GET", "api/beszel/first-run", null, function (err, data) {
			cb(!err && !!(data && data.firstRun));
		});
	};

	/**
	 * List the enabled auth methods. Newer PocketBase uses
	 * /api/collections/{collection}/auth-methods; fall back to the legacy
	 * /api/auth/methods for older hubs.
	 */
	api.authMethods = function (cb) {
		request("GET", "api/collections/users/auth-methods", null, function (err, data, xhr) {
			if (err && xhr && xhr.status === 404) {
				request("GET", "api/auth/methods", null, function (err2, data2) {
					cb(err2 ? null : data2);
				});
				return;
			}
			cb(err ? null : data);
		});
	};

	api.login = function (email, password, cb) {
		request(
			"POST",
			"api/collections/users/auth-with-password",
			{ identity: email, password: password },
			function (err, data, xhr) {
				if (err && xhr && xhr.status === 404) {
					// pre-0.23 PocketBase
					request(
						"POST",
						"api/auth/users-with-password",
						{ identity: email, password: password },
						function (err2, data2) {
							finishAuth(err2, data2, cb);
						}
					);
					return;
				}
				finishAuth(err, data, cb);
			}
		);
	};

	function finishAuth(err, data, cb) {
		if (!err && data && data.token) {
			api.setAuth(data.token, data.record);
			cb(null, data);
			return;
		}
		cb(err || { status: 0, data: null }, null);
	}

	/** Create the initial admin account (only available while the hub has no users). */
	api.createUser = function (email, password, cb) {
		request("POST", "api/beszel/create-user", { email: email, password: password }, function (err) {
			if (err) {
				cb(err);
				return;
			}
			api.login(email, password, cb);
		});
	};

	api.refreshAuth = function (cb) {
		request("POST", "api/collections/users/auth-refresh", null, function (err, data) {
			if (!err && data && data.token) {
				api.setAuth(data.token, data.record);
				cb(true);
				return;
			}
			cb(false);
		});
	};

	/* ---------- records ---------- */

	function encodeFilter(filter) {
		return "filter=" + encodeURIComponent(filter);
	}

	/**
	 * Fetch every record of a query (PocketBase caps perPage at 500).
	 * cb(err, items)
	 */
	api.records = function (collection, options, cb) {
		options = options || {};
		var perPage = options.perPage || 200;
		var all = [];
		var page = 1;
		function fetchPage() {
			var qs = ["page=" + page, "perPage=" + perPage, "skipTotal=1"];
			if (options.filter) {
				qs.push(encodeFilter(options.filter));
			}
			if (options.sort) {
				qs.push("sort=" + encodeURIComponent(options.sort));
			}
			if (options.fields) {
				qs.push("fields=" + encodeURIComponent(options.fields));
			}
			request("GET", "api/collections/" + collection + "/records?" + qs.join("&"), null, function (err, data) {
				if (err) {
					cb(err, all);
					return;
				}
				var items = (data && data.items) || [];
				all = all.concat(items);
				if (items.length === perPage && page < (options.maxPages || 20)) {
					page++;
					fetchPage();
					return;
				}
				cb(null, all);
			});
		}
		fetchPage();
	};

	/** Async task wrapper for records(). */
	BZ.records = function (collection, options) {
		return function (next) {
			api.records(collection, options, next);
		};
	};

	api.systems = function (cb) {
		api.records(
			"systems",
			{ sort: "+name", fields: "id,name,host,port,status,info,updated", perPage: 200 },
			cb
		);
	};

	/**
	 * Stats records for one system over a chart period.
	 * `after` (ms) fetches only points newer than the cached window.
	 */
	api.stats = function (collection, systemId, chartTime, after, cb) {
		var cfg = BZ.chartTimeData[chartTime] || BZ.chartTimeData["1h"];
		var from = after ? new Date(BZ.parsePbDate(after) + 1000) : new Date(Date.now() - cfg.offsetMs);
		var filter =
			'system="' +
			systemId +
			'" && type="' +
			cfg.type +
			'" && created > "' +
			pbTimestamp(from) +
			'"';
		api.records(collection, { filter: filter, sort: "created", fields: "created,stats", perPage: 300, maxPages: 10 }, cb);
	};

	/** PocketBase autodate string in UTC. */
	function pbTimestamp(d) {
		function p(n) {
			return (n < 10 ? "0" : "") + n;
		}
		return (
			d.getUTCFullYear() +
			"-" +
			p(d.getUTCMonth() + 1) +
			"-" +
			p(d.getUTCDate()) +
			" " +
			p(d.getUTCHours()) +
			":" +
			p(d.getUTCMinutes()) +
			":" +
			p(d.getUTCSeconds())
		);
	}

	/** Latest container stats snapshot for a system. */
	api.latestContainers = function (systemId, cb) {
		api.records(
			"container_stats",
			{
				filter: 'system="' + systemId + '"',
				sort: "-created",
				fields: "created,stats",
				perPage: 1,
			},
			cb
		);
	};

	/* ---------- realtime (server-sent events) ---------- */

	/**
	 * Stream live metrics for one system from the hub's rt_metrics topic.
	 *
	 * PocketBase realtime is two calls: GET /api/realtime is the SSE stream and
	 * announces a clientId in a PB_CONNECT event, then POST /api/realtime binds
	 * that clientId to a set of subscriptions and to the bearer token we send
	 * with it. EventSource reconnects by itself and re-announces PB_CONNECT, so
	 * re-subscribing on every PB_CONNECT keeps us alive across drops.
	 *
	 * Returns a close() function, or null if this browser has no EventSource.
	 */
	api.realtime = function (systemId, onData, onStatus) {
		if (typeof global.EventSource !== "function") {
			return null;
		}
		var topic = 'rt_metrics?options={"query":{"system":"' + systemId + '"}}';
		var es = new EventSource(api.base + "api/realtime");
		var closed = false;

		es.addEventListener(
			"PB_CONNECT",
			function (e) {
				var clientId = null;
				try {
					clientId = JSON.parse(e.data).clientId;
				} catch (err) {
					return;
				}
				if (!clientId || closed) {
					return;
				}
				request("POST", "api/realtime", { clientId: clientId, subscriptions: [topic] }, function (err) {
					if (closed) {
						return;
					}
					if (onStatus) {
						onStatus(err ? "error" : "open", err);
					}
				});
			},
			false
		);

		es.addEventListener(
			topic,
			function (e) {
				var payload = null;
				try {
					payload = JSON.parse(e.data);
				} catch (err) {
					return;
				}
				if (payload && payload.stats) {
					onData(payload);
				}
			},
			false
		);

		es.onerror = function () {
			if (!closed && onStatus) {
				onStatus("retrying");
			}
		};

		return function () {
			closed = true;
			es.close();
		};
	};
})(window);
