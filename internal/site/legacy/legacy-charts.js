/*
	Beszel legacy UI - SVG charts.

	Hand-rolled SVG instead of a charting library: iOS 12 renders SVG fine but
	its canvas performance (and the ES5 chart libraries that use canvas) is
	poor on an iPad Air 1. SVG also scales cleanly with the viewBox, so the
	charts are responsive without any JS resize handling.
*/
(function (global) {
	"use strict";

	var BZ = (global.BZ = global.BZ || {});

	var SVG_NS = "http://www.w3.org/2000/svg";

	function svgEl(name, attrs) {
		var node = document.createElementNS(SVG_NS, name);
		if (attrs) {
			for (var k in attrs) {
				if (attrs.hasOwnProperty(k) && attrs[k] !== null && attrs[k] !== undefined) {
					node.setAttribute(k, attrs[k]);
				}
			}
		}
		return node;
	}

	function niceCeil(value) {
		if (value <= 0) {
			return 1;
		}
		var exp = Math.floor(Math.log(value) / Math.LN10);
		var base = Math.pow(10, exp);
		var steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
		for (var i = 0; i < steps.length; i++) {
			if (steps[i] * base >= value) {
				return steps[i] * base;
			}
		}
		return 10 * base;
	}

	/** Round the axis maximum up to a friendly number for percentage axes. */
	function niceMax(value, hardMax) {
		if (hardMax) {
			return hardMax;
		}
		return niceCeil(value);
	}

	/**
	 * Build an SVG line chart.
	 *
	 * opts:
	 *   series: [{ name, color, area: bool, points: [[ms, value|null], ...] }]
	 *   yMax / yMin: optional fixed bounds
	 *   yFormat: function(value) -> axis label text
	 *   xFormat: function(ms) -> axis label text
	 *   height: viewBox height (width is fixed at 600 and scaled by CSS)
	 */
	BZ.chart = function (opts) {
		var width = 600;
		var height = opts.height || 200;
		var mL = 48;
		var mR = 10;
		var mT = 10;
		var mB = 24;
		var plotW = width - mL - mR;
		var plotH = height - mT - mB;

		var series = opts.series || [];
		var minX = null;
		var maxX = null;
		var maxY = 0;
		var s, pts, i, p;
		for (s = 0; s < series.length; s++) {
			pts = series[s].points || [];
			for (i = 0; i < pts.length; i++) {
				p = pts[i];
				if (p[0] === null) {
					continue;
				}
				if (minX === null || p[0] < minX) {
					minX = p[0];
				}
				if (maxX === null || p[0] > maxX) {
					maxX = p[0];
				}
				if (p[1] !== null && p[1] !== undefined && p[1] > maxY) {
					maxY = p[1];
				}
			}
		}

		var svg = svgEl("svg", {
			viewBox: "0 0 " + width + " " + height,
			// explicit attributes as well as the viewBox: older Safari sizes a
			// viewBox-only svg from the replaced-element default instead of the
			// aspect ratio, which squashes the chart
			width: width,
			height: height,
			"class": "spark",
		});

		if (minX === null || maxX === null || maxX <= minX) {
			var empty = svgEl("text", {
				x: width / 2,
				y: height / 2,
				"text-anchor": "middle",
				"font-size": "13",
				fill: "currentColor",
				opacity: "0.5",
			});
			empty.appendChild(document.createTextNode("no data"));
			svg.appendChild(empty);
			return svg;
		}

		var yMin = opts.yMin !== undefined ? opts.yMin : 0;
		var yMax = opts.yMax !== undefined ? opts.yMax : niceMax(maxY || 1);
		if (yMax <= yMin) {
			yMax = yMin + 1;
		}
		var yFormat = opts.yFormat || function (v) { return String(Math.round(v * 100) / 100); };
		var xFormat = opts.xFormat || BZ.fmtTime;

		function xOf(t) {
			return mL + ((t - minX) / (maxX - minX)) * plotW;
		}
		function yOf(v) {
			return mT + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
		}

		// horizontal grid + y labels
		var ticks = 4;
		for (i = 0; i <= ticks; i++) {
			var v = yMin + ((yMax - yMin) * i) / ticks;
			var y = yOf(v);
			svg.appendChild(
				svgEl("line", {
					x1: mL,
					y1: y,
					x2: width - mR,
					y2: y,
					stroke: "currentColor",
					"stroke-width": i === 0 ? "1" : "0.5",
					opacity: i === 0 ? "0.35" : "0.15",
				})
			);
			var label = svgEl("text", {
				x: mL - 6,
				y: y + 3.5,
				"text-anchor": "end",
				"font-size": "10",
				fill: "currentColor",
				opacity: "0.6",
			});
			label.appendChild(document.createTextNode(yFormat(v)));
			svg.appendChild(label);
		}

		// x labels
		var xTicks = 5;
		for (i = 0; i <= xTicks; i++) {
			var t = minX + ((maxX - minX) * i) / xTicks;
			var x = xOf(t);
			var xl = svgEl("text", {
				x: Math.min(Math.max(x, mL + 14), width - mR - 14),
				y: height - 7,
				"text-anchor": "middle",
				"font-size": "10",
				fill: "currentColor",
				opacity: "0.6",
			});
			xl.appendChild(document.createTextNode(xFormat(t)));
			svg.appendChild(xl);
		}

		// series
		for (s = 0; s < series.length; s++) {
			var ser = series[s];
			var color = ser.color || "#2563c9";
			var segments = [];
			var current = [];
			pts = ser.points || [];
			for (i = 0; i < pts.length; i++) {
				p = pts[i];
				if (p[0] === null || p[1] === null || p[1] === undefined) {
					if (current.length) {
						segments.push(current);
						current = [];
					}
					continue;
				}
				current.push("L" + xOf(p[0]).toFixed(1) + " " + yOf(Math.max(yMin, Math.min(yMax, p[1]))).toFixed(1));
			}
			if (current.length) {
				segments.push(current);
			}
			for (i = 0; i < segments.length; i++) {
				var seg = segments[i];
				if (!seg.length) {
					continue;
				}
				if (ser.area && seg.length > 1) {
					var first = seg[0].slice(1).split(" ");
					var last = seg[seg.length - 1].slice(1).split(" ");
					var areaPath =
						"M" + first[0] + " " + yOf(yMin).toFixed(1) + " " + seg.join(" ") +
						" L" + last[0] + " " + yOf(yMin).toFixed(1) + " Z";
					svg.appendChild(
						svgEl("path", { d: areaPath, fill: color, "fill-opacity": "0.14", stroke: "none" })
					);
				}
				svg.appendChild(
					svgEl("path", {
						d: seg.join(" ").replace(/^L/, "M"),
						fill: "none",
						stroke: color,
						"stroke-width": "1.6",
						"stroke-linejoin": "round",
					})
				);
			}
		}

		return svg;
	};

	/** Small inline sparkline for the systems table. */
	BZ.sparkline = function (values, color) {
		var width = 120;
		var height = 26;
		var svg = svgEl("svg", {
			viewBox: "0 0 " + width + " " + height,
			width: width,
			height: height,
			"class": "sparkline",
		});
		var nums = [];
		var i;
		for (i = 0; i < values.length; i++) {
			if (values[i] !== null && values[i] !== undefined && !isNaN(values[i])) {
				nums.push(values[i]);
			}
		}
		if (!nums.length) {
			return svg;
		}
		var max = 0;
		for (i = 0; i < nums.length; i++) {
			if (nums[i] > max) {
				max = nums[i];
			}
		}
		if (max <= 0) {
			max = 1;
		}
		var step = values.length > 1 ? width / (values.length - 1) : width;
		var d = "";
		var started = false;
		var x = 0;
		for (i = 0; i < values.length; i++, x = i * step) {
			var v = values[i];
			if (v === null || v === undefined || isNaN(v)) {
				started = false;
				continue;
			}
			var y = height - 2 - (v / max) * (height - 5);
			d += (started ? " L" : " M") + x.toFixed(1) + " " + y.toFixed(1);
			started = true;
		}
		if (d) {
			svg.appendChild(
				svgEl("path", {
					d: d.replace(/^\s*M/, "M"),
					fill: "none",
					stroke: color || "#2563c9",
					"stroke-width": "1.4",
				})
			);
		}
		return svg;
	};

	/** Threshold color used for meters / sparklines, mirroring the main UI. */
	BZ.meterColor = function (value, status) {
		if (status && status !== "up") {
			return "#b6bac1";
		}
		var warn = BZ.settings.colorWarn || 65;
		var crit = BZ.settings.colorCrit || 90;
		if (value >= crit) {
			return "#d43b3b";
		}
		if (value >= warn) {
			return "#d9a520";
		}
		return "#2fa84f";
	};
})(window);
