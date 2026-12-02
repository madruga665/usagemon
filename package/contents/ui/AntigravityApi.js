.pragma library

// Parses the `agy` CLI's local RetrieveUserQuotaSummary response (fetched by
// fetch-antigravity-usage.sh) into the same shape UsageApi.js/ClineApi.js
// produce, so the rest of the widget is source-agnostic:
//
//   { ok, error, session, week, extraLimits: [], raw }
//
// where session/week/each-extra are { label, percent, resets, resetsAt, severity }.
//
// Antigravity's response shape (observed live via `agy`'s embedded server):
//   { groups: [
//       { displayName: "Gemini Models", buckets: [
//           { bucketId: "gemini-weekly", window: "weekly", remainingFraction, resetTime },
//           { bucketId: "gemini-5h",     window: "5h",      remainingFraction, resetTime }
//       ] },
//       { displayName: "Claude and GPT models", buckets: [ ... "3p-weekly", "3p-5h" ... ] }
//   ] }
//
// Antigravity pools quota per *group* (Gemini vs. Claude+GPT), not per
// model, and each group has its own 5h/weekly pair. There is no severity
// field, so colors fall back to the configurable warning/critical
// thresholds. To fit the widget's single session/week pair, Gemini Models
// buckets are preferred for session/week (falling back to any Gemini bucket,
// then the most-used bucket if Gemini is absent) and the other groups'
// buckets land in extraLimits (labelled with their group name) so nothing
// is lost — just deprioritized in the compact view.

function formatReset(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    var h = d.getHours();
    var m = d.getMinutes();
    var ap = h < 12 ? "am" : "pm";
    var h12 = h % 12;
    if (h12 === 0) h12 = 12;
    var time = m === 0 ? ("" + h12 + ap)
                       : (h12 + ":" + (m < 10 ? "0" : "") + m + ap);
    return months[d.getMonth()] + " " + d.getDate() + ", " + time;
}

function parseUsage(jsonText) {
    var result = {
        ok: false,
        error: null,
        session: null,
        week: null,
        extraLimits: [],
        groups: [],
        raw: jsonText || ""
    };

    if (!jsonText || jsonText.trim().length === 0) {
        result.error = "Empty Antigravity response";
        return result;
    }

    var data;
    try {
        data = JSON.parse(jsonText);
    } catch (e) {
        result.error = "Invalid Antigravity response";
        return result;
    }

    if (!data || typeof data !== "object") {
        result.error = "Empty Antigravity response";
        return result;
    }

    if (data.error) {
        result.error = (typeof data.error === "string")
                     ? data.error
                     : (data.error.message || "Antigravity error");
        return result;
    }

    var groups = data.groups;
    if (!Array.isArray(groups) || groups.length === 0) {
        result.error = "No quota groups in Antigravity response";
        return result;
    }

    function windowOrder(win) {
        if (win === "5h") return 0;
        if (win === "weekly") return 1;
        return 2;
    }

    function windowLabel(win, displayName) {
        if (win === "5h") return "Session";
        if (win === "weekly") return "Week";
        return displayName || win || "Limit";
    }

    // Flatten every bucket (for compact summary / notifications) AND preserve
    // per-group structure (for sectioned display in the popup).
    var entries = [];
    for (var i = 0; i < groups.length; i++) {
        var g = groups[i];
        if (!g || !Array.isArray(g.buckets)) continue;
        var groupName = g.displayName || "Antigravity";
        var groupLimits = [];
        for (var j = 0; j < g.buckets.length; j++) {
            var b = g.buckets[j];
            if (!b || typeof b.remainingFraction !== "number") continue;
            var resetsAt = b.resetTime ? Date.parse(b.resetTime) : 0;
            if (isNaN(resetsAt)) resetsAt = 0;
            var pct = Math.round((1 - b.remainingFraction) * 100);
            if (resetsAt > 0 && Date.now() > resetsAt) {
                pct = 0;
            }
            var win = (b.window || "").toString();
            var entry = {
                group: groupName,
                bucketId: (b.bucketId || "").toString(),
                window: win,
                label: windowLabel(win, b.displayName || ""),
                percent: pct,
                resets: formatReset(b.resetTime),
                resetsAt: resetsAt,
                severity: ""
            };
            entries.push(entry);
            groupLimits.push(entry);
        }
        if (groupLimits.length > 0) {
            groupLimits.sort(function (a, b) {
                return windowOrder(a.window) - windowOrder(b.window);
            });
            result.groups.push({
                name: groupName,
                limits: groupLimits.map(function (e) {
                    return {
                        label: e.label,
                        percent: e.percent,
                        resets: e.resets,
                        resetsAt: e.resetsAt,
                        severity: e.severity
                    };
                })
            });
        }
    }

    if (entries.length === 0) {
        result.error = "No usable buckets in Antigravity response";
        return result;
    }

    // Prefer Gemini Models buckets for the primary session/week pair shown in
    // the compact widget; fall back to any Gemini bucket, then to the most-used
    // bucket if Gemini data isn't present. Other buckets go to extraLimits.
    function worstOf(list) {
        var best = null;
        for (var k = 0; k < list.length; k++) {
            if (!best || list[k].percent > best.percent) best = list[k];
        }
        return best;
    }

    function pickPreferred(list) {
        var primaryGemini = list.filter(function (e) {
            return e.group.toLowerCase() === "gemini models"
                || e.bucketId === "gemini-5h"
                || e.bucketId === "gemini-weekly";
        });
        if (primaryGemini.length > 0) return worstOf(primaryGemini);

        var anyGemini = list.filter(function (e) {
            return e.group.toLowerCase().indexOf("gemini") !== -1
                || e.bucketId.toLowerCase().indexOf("gemini") === 0;
        });
        if (anyGemini.length > 0) return worstOf(anyGemini);

        return worstOf(list);
    }

    var fiveHour = entries.filter(function (e) { return e.window === "5h"; });
    var weekly = entries.filter(function (e) { return e.window === "weekly"; });
    var sessionPick = pickPreferred(fiveHour);
    var weekPick = pickPreferred(weekly);

    entries.forEach(function (e) {
        if (e === sessionPick || e === weekPick) return;
        var suffix = e.window === "5h" ? "session"
                   : (e.window === "weekly" ? "week" : e.label.toLowerCase());
        result.extraLimits.push({
            label: e.group + " " + suffix,
            percent: e.percent,
            resets: e.resets,
            resetsAt: e.resetsAt,
            severity: e.severity
        });
    });

    if (sessionPick) {
        result.session = {
            label: "session",
            group: sessionPick.group,
            percent: sessionPick.percent,
            resets: sessionPick.resets,
            resetsAt: sessionPick.resetsAt,
            severity: sessionPick.severity
        };
    }
    if (weekPick) {
        result.week = {
            label: "week (all models)",
            group: weekPick.group,
            percent: weekPick.percent,
            resets: weekPick.resets,
            resetsAt: weekPick.resetsAt,
            severity: weekPick.severity
        };
    }

    if (!result.session && !result.week && result.extraLimits.length === 0) {
        result.error = "No usable limits in Antigravity response";
        return result;
    }

    result.ok = true;
    return result;
}
