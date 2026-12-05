"use client";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "../../lib/supabaseClient";
import { distanceMeters } from "../../lib/geo";
import CameraCapture from "./CameraCapture";
import { getCurrentUser, localDateKey, signOutDeactivated } from "../../lib/session";
import { identifyUser, reportError } from "../../lib/monitoring";
import {
  readQueue,
  enqueue,
  submitAttendanceRecord,
  flushQueue,
  submitLeaveRecord,
  deleteTodaysLeaveRecord,
  isPermanentError,
  readRejected,
  dismissRejected,
} from "../../lib/offlineQueue";

const REASON_LABELS = { day_off: "Day Off", sick_leave: "Sick Leave", absent: "Absent" };

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}
function todayKey() {
  // local (Philippine) date, not UTC
  return localDateKey();
}
function cacheKey(uid) {
  return `att_cache_v1_${uid}`;
}
function readCache(uid) {
  try {
    return JSON.parse(localStorage.getItem(cacheKey(uid)) || "{}");
  } catch {
    return {};
  }
}
function writeCache(uid, data) {
  try {
    localStorage.setItem(cacheKey(uid), JSON.stringify({ ...readCache(uid), ...data }));
  } catch {}
}
function fmtTime(iso) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
function fmtExpected(t) {
  // "09:00:00" from the database -> "9:00 AM"
  const [h, m] = String(t).split(":").map(Number);
  const d = new Date();
  d.setHours(h, m || 0, 0, 0);
  return fmtTime(d.toISOString());
}
function fmtDuration(ms) {
  const mins = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(mins / 60);
  return h ? `${h} h ${mins % 60} m` : `${mins} m`;
}
function fmtHrs(inIso, outIso) {
  return ((new Date(outIso) - new Date(inIso)) / 3600000).toFixed(1);
}
// Check-in: selfie + photo of the site (back camera). Check-out: selfie only.
const CHECKIN_SHOTS = [
  { facing: "user", title: "Selfie", hint: "Center your face in the frame.", maxDim: 560, quality: 0.55 },
  { facing: "environment", title: "Photo of the site", hint: "Show the store front, signage or display area.", maxDim: 720, quality: 0.55 },
];
const CHECKOUT_SHOTS = [CHECKIN_SHOTS[0]];

function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("Geolocation not supported"));
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 20000,
      maximumAge: 0,
    });
  });
}

function draftKey(uid, locationId) {
  return `visit_notes_draft_v1_${uid}_${locationId}_${todayKey()}`;
}

const IconCheck = () => (
  <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /><path d="M10 17l5-5-5-5" /><path d="M15 12H3" /></svg>
);
const IconOut = () => (
  <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5" /><path d="M21 12H9" /></svg>
);
const IconTick = ({ size = 14 }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
);
const IconMegaphone = () => (
  <svg aria-hidden="true" className="notice-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1Z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /></svg>
);
const IconPin = () => (
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11Z" /><circle cx="12" cy="10" r="2.5" /></svg>
);
const IconHome = () => (
  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /><path d="M9 22V12h6v10" /></svg>
);
const IconHistory = () => (
  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l4 2" /></svg>
);
const IconProfile = () => (
  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></svg>
);

// Bottom sheet: a dialog for screen readers, closes with Escape or a tap outside,
// and gives focus back to the button that opened it.
function Sheet({ title, onClose, children }) {
  const ref = useRef(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const opener = document.activeElement;
    ref.current?.focus({ preventScroll: true });
    const onKey = (e) => {
      if (e.key === "Escape") closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener && opener.isConnected && typeof opener.focus === "function") opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className="sheet-overlay" onClick={onClose}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={ref}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id={titleId}>{title}</h3>
        {children}
      </div>
    </div>
  );
}

export default function CheckinPage() {
  const router = useRouter();
  const pendingActionRef = useRef(null); // { locationId, type, notes }
  const gpsRef = useRef(null); // location lookup started while the photos are being taken

  const [userId, setUserId] = useState(null);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [isHrAdmin, setIsHrAdmin] = useState(false);
  const [sites, setSites] = useState([]); // [{location, expected_time}]
  const [todaysLogs, setTodaysLogs] = useState([]);
  const [leaveToday, setLeaveToday] = useState(null);
  const [selectedLocationId, setSelectedLocationId] = useState(null);
  const [draftNote, setDraftNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  const [pendingCount, setPendingCount] = useState(0);
  const [error, setError] = useState("");
  const [isOffline, setIsOffline] = useState(false);
  const [tab, setTab] = useState("home");
  const [sheet, setSheet] = useState(null); // 'select' | 'confirm' | 'summary' | 'leave'
  const [leaveReason, setLeaveReason] = useState("day_off");
  const [leaveNote, setLeaveNote] = useState("");
  const [historyRows, setHistoryRows] = useState(null);
  const [announcements, setAnnouncements] = useState([]); // active announcements addressed to me
  const [dismissedIds, setDismissedIds] = useState(() => new Set());
  const [usingSaved, setUsingSaved] = useState(false); // showing data saved on the phone (offline)
  const [cameraSteps, setCameraSteps] = useState(null); // in-app camera open when set
  const [rejected, setRejected] = useState([]); // saved check-ins the server refused
  const [refreshing, setRefreshing] = useState(false); // showing the saved copy while today's data loads
  const [nearby, setNearby] = useState(null); // { dist, inside } when location access is already allowed
  const [, setClock] = useState(0); // re-render each minute so "time on site" stays current

  const toastTimer = useRef(null);
  const showToast = (msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 3500);
  };

  const bySite = useMemo(() => {
    const map = {};
    todaysLogs.forEach((l) => {
      if (!map[l.location_id]) map[l.location_id] = { checkIn: null, checkOut: null };
      if (l.type === "check_in") {
        map[l.location_id].checkIn = l.captured_at;
        map[l.location_id].checkOut = null;
      } else {
        map[l.location_id].checkOut = l.captured_at;
      }
    });
    return map;
  }, [todaysLogs]);

  const activeLocationId = useMemo(() => {
    const entry = Object.entries(bySite).find(([, v]) => v.checkIn && !v.checkOut);
    return entry ? entry[0] : null;
  }, [bySite]);

  useEffect(() => {
    if (sites.length === 0) return;
    if (activeLocationId) {
      setSelectedLocationId(activeLocationId);
    } else if (!selectedLocationId || !sites.find((s) => s.location.id === selectedLocationId)) {
      setSelectedLocationId(sites[0].location.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sites, activeLocationId]);

  useEffect(() => {
    if (!userId || !selectedLocationId) return;
    try {
      setDraftNote(localStorage.getItem(draftKey(userId, selectedLocationId)) || "");
    } catch {
      setDraftNote("");
    }
  }, [userId, selectedLocationId]);

  // Loads today's data. With savedOnly it only shows the copy saved on this phone,
  // which is instant; the start-up code then refreshes it from the server.
  const loadData = useCallback(async (uid, { savedOnly = false } = {}) => {
    const today = todayKey();
    const cache = readCache(uid);

    // check-ins saved on the phone but not yet synced still count for today's status
    const queuedToday = readQueue()
      .filter((r) => r.coordinator_id === uid && localDateKey(new Date(r.captured_at)) === today)
      .map((r) => ({ id: r.id, location_id: r.location_id, type: r.type, captured_at: r.captured_at, notes: r.notes }));
    const withQueued = (logs) => {
      const seen = new Set(logs.map((l) => l.id));
      return [...logs, ...queuedToday.filter((q) => !seen.has(q.id))].sort(
        (a, b) => new Date(a.captured_at) - new Date(b.captured_at)
      );
    };

    try {
      if (savedOnly) throw new Error("saved copy only");
      if (typeof navigator !== "undefined" && !navigator.onLine) throw new Error("offline");

      // All four at once: each is a round trip to Singapore, so waiting for them
      // one after another made the screen slow to appear on mobile data.
      const [
        { data: assignments, error: aErr },
        { data: logs, error: lErr },
        { data: leave },
        { data: announce },
      ] = await Promise.all([
        supabase
          .from("location_assignments")
          .select("location_id, expected_time, store_label, locations(id, name, address, lat, lng, radius_meters, active)")
          .eq("coordinator_id", uid)
          .eq("active", true),
        supabase
          .from("attendance_logs")
          .select("id, location_id, type, captured_at, notes")
          .eq("coordinator_id", uid)
          .gte("captured_at", startOfToday())
          .order("captured_at", { ascending: true }),
        supabase
          .from("leave_records")
          .select("id, reason, note")
          .eq("coordinator_id", uid)
          .eq("leave_date", today)
          .maybeSingle(),
        // Only announcements addressed to this user.
        supabase
          .from("announcements")
          .select("id, message, created_at, announcement_recipients!inner(coordinator_id)")
          .eq("announcement_recipients.coordinator_id", uid)
          .eq("active", true)
          .order("created_at", { ascending: false })
          .limit(5),
      ]);
      if (aErr) throw aErr;
      if (lErr) throw lErr;
      const list = (assignments || [])
        .filter((a) => a.locations && a.locations.active !== false)
        // A store label (e.g. the store inside a mall) is shown with the site name.
        .map((a) => ({
          location: a.store_label ? { ...a.locations, name: `${a.locations.name} · ${a.store_label}` } : a.locations,
          expected_time: a.expected_time,
        }));

      setSites(list);
      setTodaysLogs(withQueued(logs || []));
      setLeaveToday(leave || null);
      setAnnouncements(announce || []);
      setUsingSaved(false);
      writeCache(uid, { sites: list, day: today, logs: logs || [], leave: leave || null, announcements: announce || [] });
    } catch (e) {
      // Offline (or the server can't be reached): use what was saved on the phone last time.
      setSites(cache.sites || []);
      setTodaysLogs(withQueued(cache.day === today ? cache.logs || [] : []));
      setLeaveToday(cache.day === today ? cache.leave || null : null);
      setAnnouncements(cache.announcements || []);
      if (!savedOnly) {
        setUsingSaved(true);
        const online = typeof navigator === "undefined" || navigator.onLine;
        if (online && !cache.sites) setError(e?.message || "Couldn't load your sites. Check your connection.");
      }
    }

    setPendingCount(readQueue().filter((r) => r.coordinator_id === uid).length);
    setRejected(readRejected().filter((r) => r.coordinator_id === uid));
    setHistoryRows(null); // reload History next time it's opened
  }, []);

  const loadHistory = useCallback(async (uid) => {
    const since = new Date();
    since.setDate(since.getDate() - 30);
    const [{ data: logs }, { data: leaves }] = await Promise.all([
      supabase
        .from("attendance_logs")
        .select("location_id, type, captured_at, notes, locations(name)")
        .eq("coordinator_id", uid)
        .gte("captured_at", since.toISOString())
        .order("captured_at", { ascending: true }),
      supabase
        .from("leave_records")
        .select("leave_date, reason, note")
        .eq("coordinator_id", uid)
        .gte("leave_date", localDateKey(since))
        .order("leave_date", { ascending: false }),
    ]);

    const days = {};
    (logs || []).forEach((l) => {
      const dayStr = new Date(l.captured_at).toDateString();
      if (!days[dayStr]) days[dayStr] = { visits: {}, order: [] };
      if (!days[dayStr].visits[l.location_id]) {
        days[dayStr].visits[l.location_id] = { name: l.locations?.name || "Site", checkIn: null, checkOut: null, notes: null };
        days[dayStr].order.push(l.location_id);
      }
      if (l.type === "check_in") days[dayStr].visits[l.location_id].checkIn = l.captured_at;
      else {
        days[dayStr].visits[l.location_id].checkOut = l.captured_at;
        if (l.notes) days[dayStr].visits[l.location_id].notes = l.notes;
      }
    });

    const leaveByDay = {};
    (leaves || []).forEach((l) => {
      const dayStr = new Date(l.leave_date + "T00:00:00").toDateString();
      leaveByDay[dayStr] = l;
    });

    const allDayStrs = new Set([...Object.keys(days), ...Object.keys(leaveByDay)]);
    const rows = Array.from(allDayStrs)
      .map((dayStr) => ({
        dayStr,
        date: new Date(dayStr),
        visits: days[dayStr] ? days[dayStr].order.map((id) => days[dayStr].visits[id]) : [],
        leave: leaveByDay[dayStr] || null,
      }))
      .sort((a, b) => b.date - a.date);

    setHistoryRows(rows);
  }, []);

  useEffect(() => {
    (async () => {
      const user = await getCurrentUser();
      if (!user) {
        router.replace("/login");
        return;
      }
      const uid = user.id;
      setUserId(uid);
      setEmail(user.email || "");

      // Show the copy saved on this phone straight away (the check-in button stays
      // off until the fresh data arrives), then refresh everything from the server.
      const saved = readCache(uid);
      if (saved.sites && saved.profile) {
        setFullName(saved.profile.full_name || user.email);
        setIsHrAdmin(saved.profile.role === "hr_admin" || saved.profile.role === "super_admin");
        await loadData(uid, { savedOnly: true });
        setRefreshing(true);
        setLoading(false);
      }

      // The account check and today's data load at the same time.
      const dataReq = loadData(uid);
      let profile = null;
      try {
        const { data, error: pErr } = await supabase
          .from("profiles")
          .select("full_name, role, active, must_change_password")
          .eq("id", uid)
          .maybeSingle();
        if (!pErr && !data && !user.offline && navigator.onLine) {
          // the account no longer exists
          await signOutDeactivated(router);
          return;
        }
        profile = data;
        if (data?.must_change_password) {
          router.replace("/change-password");
          return;
        }
      } catch {}
      if (profile) {
        writeCache(uid, { profile });
      } else {
        profile = readCache(uid).profile || null; // offline: last known profile
      }
      if (profile && profile.active === false) {
        await signOutDeactivated(router);
        return;
      }
      identifyUser(uid, profile?.role);
      setFullName(profile?.full_name || user.email);
      setIsHrAdmin(profile?.role === "hr_admin" || profile?.role === "super_admin");

      await dataReq;
      setRefreshing(false);
      setLoading(false);
      flushQueue(() => loadData(uid));
    })();
  }, [loadData, router]);

  useEffect(() => {
    if (tab === "history" && userId && historyRows === null && !isOffline) {
      loadHistory(userId);
    }
  }, [tab, userId, historyRows, loadHistory, isOffline]);

  useEffect(() => {
    setIsOffline(typeof navigator !== "undefined" && !navigator.onLine);
    const onOnline = () => {
      setIsOffline(false);
      if (userId) {
        showToast("Back online. Syncing…");
        flushQueue(() => loadData(userId));
      }
    };
    const onOffline = () => setIsOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [userId, loadData]);

  const selectedLoc = sites.find((s) => s.location.id === selectedLocationId)?.location || null;
  const checkedInNow = !!activeLocationId;

  // Distance to the chosen site, shown on the site card before check-in. Only when the
  // phone already allows location for this app: it never asks for permission by itself.
  useEffect(() => {
    setNearby(null);
    if (!selectedLoc || selectedLoc.lat == null || checkedInNow || isOffline) return;
    if (typeof navigator === "undefined" || !navigator.permissions || !navigator.geolocation) return;
    let cancelled = false;
    navigator.permissions
      .query({ name: "geolocation" })
      .then((p) => {
        if (cancelled || p.state !== "granted") return;
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            if (cancelled) return;
            const dist = Math.round(distanceMeters(pos.coords.latitude, pos.coords.longitude, selectedLoc.lat, selectedLoc.lng));
            setNearby({ dist, inside: dist <= (selectedLoc.radius_meters || 200) });
          },
          () => {},
          { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 }
        );
      })
      .catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLoc?.id, selectedLoc?.lat, selectedLoc?.lng, checkedInNow, isOffline]);

  useEffect(() => {
    if (!checkedInNow) return;
    const t = setInterval(() => setClock((c) => c + 1), 60 * 1000);
    return () => clearInterval(t);
  }, [checkedInNow]);

  function dismissAnnouncement(id) {
    setDismissedIds((prev) => new Set(prev).add(id));
  }

  function onNotesChange(text) {
    setDraftNote(text);
    if (userId && selectedLocationId) {
      try {
        localStorage.setItem(draftKey(userId, selectedLocationId), text);
      } catch {}
    }
  }

  const selectedSite = sites.find((s) => s.location.id === selectedLocationId)?.location || null;
  const selectedStatus = selectedLocationId
    ? bySite[selectedLocationId]?.checkOut
      ? "done"
      : bySite[selectedLocationId]?.checkIn
      ? "active"
      : "none"
    : "none";
  const nextAction = selectedStatus === "active" ? "check_out" : "check_in";
  const anyVisitToday = todaysLogs.length > 0;

  function openBigButton() {
    setError("");
    if (nextAction === "check_out") {
      setSheet("summary");
    } else {
      setSheet("confirm");
    }
  }

  function proceedToCapture(type) {
    pendingActionRef.current = {
      locationId: selectedLocationId,
      type,
      notes: type === "check_out" ? draftNote : null,
    };
    setSheet(null);
    // start finding the location now, while the photos are being taken
    gpsRef.current = getPosition();
    gpsRef.current.catch(() => {}); // handled when the photos are done
    setCameraSteps(type === "check_in" ? CHECKIN_SHOTS : CHECKOUT_SHOTS);
  }

  function onCameraCancel() {
    setCameraSteps(null);
    pendingActionRef.current = null;
    gpsRef.current = null;
  }

  async function onPhotosTaken(photos) {
    setCameraSteps(null);
    const action = pendingActionRef.current;
    if (!action || !photos?.length) return;

    const site = sites.find((s) => s.location.id === action.locationId)?.location;
    if (!site) return;

    setBusy(true);
    try {
      const [photoDataUrl, sitePhotoDataUrl = null] = photos;
      let position;
      try {
        position = await gpsRef.current;
      } catch {
        position = await getPosition(); // first attempt timed out while taking photos: try once more
      }

      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      const accuracy_m = position.coords.accuracy;
      const dist = distanceMeters(lat, lng, site.lat, site.lng);
      const is_flagged = dist > (site.radius_meters || 200);

      const record = {
        id: crypto.randomUUID(),
        coordinator_id: userId,
        location_id: site.id,
        type: action.type,
        captured_at: new Date().toISOString(),
        lat,
        lng,
        accuracy_m,
        distance_from_site_m: Math.round(dist),
        is_flagged,
        photoDataUrl,
        sitePhotoDataUrl,
        notes: action.notes,
      };

      const result = await submitAttendanceRecord(record);
      if (result.ok) {
        const verb = action.type === "check_in" ? "Checked in" : "Checked out";
        showToast(
          is_flagged
            ? `${verb}, ${Math.round(dist)} m from the site. Your PM will see this.`
            : action.type === "check_in"
            ? `Checked in at ${fmtTime(record.captured_at)}`
            : "Checked out. Nice work."
        );
        if (action.type === "check_out" && userId) {
          try { localStorage.removeItem(draftKey(userId, site.id)); } catch {}
          setDraftNote("");
        }
      } else if (isPermanentError(result.error)) {
        // the server refused it (e.g. site no longer assigned): saving it for later won't help
        throw new Error(result.error.message || "This check-in couldn't be saved.");
      } else {
        reportError(result.error, { where: "upload", type: action.type, queued: true }, "warning");
        try {
          enqueue(record);
        } catch {
          throw new Error("Your phone has no room left for offline check-ins. Connect to the internet so they can sync, then try again.");
        }
        showToast(navigator.onLine ? "Couldn't upload yet — saved, will retry automatically" : "No connection — saved, will sync automatically");
      }
      await loadData(userId);
    } catch (err) {
      if (err && typeof err.code === "number") {
        if (err.code === 1) {
          setError("Location access is turned off. Enable it in your browser/phone settings, then try again.");
        } else if (err.code === 3) {
          setError("Getting your location took too long. Move to an open area and try again.");
        } else {
          setError("Couldn't get your location. Try again in a moment.");
        }
      } else {
        reportError(err, { where: "check-in" });
        setError(err.message || "Could not capture location/photo. Check permissions and try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncNow() {
    showToast("Syncing…");
    await flushQueue(() => loadData(userId));
    showToast("Sync complete");
  }

  async function handleLogout() {
    await supabase.auth.signOut();
    router.replace("/login");
  }

  async function handleSubmitLeave() {
    setBusy(true);
    setError("");
    const result = await submitLeaveRecord({ coordinator_id: userId, reason: leaveReason, note: leaveNote, leave_date: todayKey() });
    setBusy(false);
    if (result.ok) {
      setSheet(null);
      setLeaveNote("");
      showToast(`Marked as ${REASON_LABELS[leaveReason]}`);
      await loadData(userId);
    } else {
      setError(isOffline ? "You're offline — connect and try again." : result.error?.message || "Could not save. Try again.");
    }
  }

  async function handleRemoveLeave() {
    if (!leaveToday) return;
    setBusy(true);
    const result = await deleteTodaysLeaveRecord(leaveToday.id);
    setBusy(false);
    if (result.ok) {
      showToast("Removed");
      await loadData(userId);
    } else {
      setError(result.error?.message || "Could not remove. Try again.");
    }
  }

  if (loading) {
    return (
      <div className="container">
        <p className="muted">Loading your sites…</p>
      </div>
    );
  }

  const today = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

  const siteName = (id) => sites.find((s) => s.location.id === id)?.location.name || "Site";
  const selectedAssign = sites.find((s) => s.location.id === selectedLocationId) || null;
  const siteDetail = (s) =>
    [s?.location?.address, s?.expected_time ? `Expected ${fmtExpected(s.expected_time)}` : null].filter(Boolean).join(" · ");
  const visit = selectedLocationId ? bySite[selectedLocationId] : null;
  const onSiteFor = visit?.checkIn && !visit?.checkOut ? fmtDuration(new Date() - new Date(visit.checkIn)) : "";

  // Sync status, shown as a pill in the header.
  const sync = isOffline
    ? { cls: "pending", text: "Offline" }
    : refreshing
    ? { cls: "busy", text: "Updating…" }
    : pendingCount > 0
    ? { cls: "pending", text: `${pendingCount} to sync` }
    : usingSaved
    ? { cls: "pending", text: "Saved copy" }
    : { cls: "ok", text: "All synced" };

  // Today: every check-in and check-out, oldest first.
  const timeline = todaysLogs.map((l) => ({
    key: l.id,
    label: `${l.type === "check_in" ? "Checked in" : "Checked out"} · ${siteName(l.location_id)}`,
    time: fmtTime(l.captured_at),
  }));
  if (onSiteFor) timeline.push({ key: "now", label: "On site now", time: onSiteFor });
  if (timeline.length === 0 && selectedAssign?.expected_time) {
    timeline.push({ key: "exp", label: `Expected at ${selectedAssign.location.name}`, time: fmtExpected(selectedAssign.expected_time) });
  }

  const doneSites = Object.values(bySite).filter((v) => v.checkOut);
  const totalMs = doneSites.reduce((sum, v) => sum + (new Date(v.checkOut) - new Date(v.checkIn)), 0);

  return (
    <div className="container">
      <div className="app-header">
        <div className="brand-row">
          <img src="/rera-icon.png" className="brand-mark" alt="Rera" />
          <div>
            <h1>Hi, {fullName.split(" ")[0]}</h1>
            <span className="muted">{today}</span>
          </div>
        </div>
        <div className="header-side">
          <span className={`sync-pill ${sync.cls}`}>
            {sync.cls === "ok" ? <IconTick /> : <span className="offline-dot" aria-hidden="true" />}
            {sync.text}
          </span>
          {isHrAdmin && (
            <button className="link" onClick={() => router.push("/admin")}>Admin</button>
          )}
        </div>
      </div>

      {announcements.filter((a) => !dismissedIds.has(a.id)).map((a) => (
        <div className="notice" key={a.id}>
          <IconMegaphone />
          <p>{a.message}</p>
          <button className="link icon-btn" aria-label="Dismiss announcement" onClick={() => dismissAnnouncement(a.id)}>✕</button>
        </div>
      ))}

      {tab === "home" && (
        <>
          {isOffline && (
            <div className="offline-banner">
              <span className="offline-dot" />
              You're offline. Check-ins are saved on your phone and sync by themselves.
            </div>
          )}

          {usingSaved && !isOffline && (
            <div className="offline-banner">
              <span className="offline-dot" />
              Can't reach the server. Showing your saved sites.
            </div>
          )}

          {pendingCount > 0 && (
            <div className="card tint-pending">
              <div className="row-between">
                <span>{pendingCount} check-in{pendingCount > 1 ? "s" : ""} waiting to sync</span>
                <button className="secondary" style={{ width: "auto" }} onClick={handleSyncNow}>Sync now</button>
              </div>
            </div>
          )}

          {rejected.map((r) => (
            <div className="error-box" role="alert" key={r.id}>
              <div>
                A {r.type === "check_out" ? "check-out" : "check-in"} saved on {new Date(r.captured_at).toLocaleString()} couldn&apos;t be uploaded: {r.reason}
                {" "}Let your project manager know.
              </div>
              <button className="link" style={{ padding: 0, marginTop: 4 }}
                onClick={() => { dismissRejected(r.id); setRejected((prev) => prev.filter((x) => x.id !== r.id)); }}>
                Dismiss
              </button>
            </div>
          ))}

          {error && <div className="error-box" role="alert">{error}</div>}

          {sites.length === 0 && (
            <div className="card">
              <p className="muted" style={{ margin: 0 }}>
                {isHrAdmin
                  ? "This is the coordinator check-in screen. Admin accounts aren't assigned to sites."
                  : "No sites assigned to you yet. Ask your project manager to assign you a site."}
              </p>
            </div>
          )}

          {sites.length > 0 && leaveToday && (
            <div className="card tint-info leave-status-card">
              <p className="card-label">Today</p>
              <p className="card-title">{REASON_LABELS[leaveToday.reason]}</p>
              <p className="muted">{leaveToday.note || "No note added."}</p>
              <button className="secondary" style={{ width: "auto" }} onClick={handleRemoveLeave} disabled={busy}>
                Remove
              </button>
            </div>
          )}

          {sites.length > 0 && !leaveToday && (
            <>
              <section className="card site-card" aria-labelledby="site-label">
                <div className="row-between top">
                  <div style={{ minWidth: 0 }}>
                    <p className="card-label" id="site-label">Today's site</p>
                    <p className="card-title" id="site-name">{selectedSite?.name || "Choose a site"}</p>
                    {siteDetail(selectedAssign) && <p className="muted site-detail">{siteDetail(selectedAssign)}</p>}
                  </div>
                  {!activeLocationId && sites.length > 1 && (
                    <button
                      className="change-btn"
                      aria-haspopup="dialog"
                      aria-describedby="site-name"
                      onClick={() => setSheet("select")}
                    >
                      Change
                    </button>
                  )}
                </div>
                {nearby && selectedStatus !== "done" && (
                  <p className={`near-line ${nearby.inside ? "ok" : "far"}`}>
                    <IconPin />
                    {nearby.inside
                      ? `You're at the site · about ${nearby.dist} m from the pin`
                      : `About ${nearby.dist >= 1000 ? `${(nearby.dist / 1000).toFixed(1)} km` : `${nearby.dist} m`} from the site`}
                  </p>
                )}
                {activeLocationId && <p className="muted site-detail" style={{ marginTop: 10 }}>You're checked in here. Check out before you switch sites.</p>}
              </section>

              {selectedStatus === "done" ? (
                <section className="card done-card">
                  <span className="done-icon"><IconTick size={28} /></span>
                  <p className="card-title">Visit complete</p>
                  <p className="muted">
                    {fmtTime(visit.checkIn)} to {fmtTime(visit.checkOut)} · {fmtHrs(visit.checkIn, visit.checkOut)} hrs on site
                  </p>
                  {sites.length > 1 && (
                    <button className="secondary" style={{ width: "auto" }} onClick={() => setSheet("select")}>
                      Choose another site
                    </button>
                  )}
                </section>
              ) : (
                <div className="action-zone">
                  <button
                    className={`big-btn ${nextAction === "check_out" ? "checked-in" : ""}`}
                    disabled={busy || refreshing || !selectedLocationId}
                    onClick={openBigButton}
                  >
                    {nextAction === "check_out" ? <IconOut /> : <IconCheck />}
                    {busy ? "Working…" : nextAction === "check_out" ? "Check Out" : "Check In"}
                  </button>
                  <div className="status-line" aria-live="polite">
                    {selectedStatus === "active"
                      ? `Checked in at ${fmtTime(visit.checkIn)} · ${onSiteFor} on site`
                      : "Not checked in yet"}
                  </div>
                </div>
              )}

              {selectedStatus === "active" && (
                <div className="notes-block">
                  <label className="notes-label" htmlFor="visit-notes">Visit notes <span className="muted">(saved as you type)</span></label>
                  <textarea
                    id="visit-notes"
                    placeholder="Stock levels, display issues, anything to report…"
                    value={draftNote}
                    onChange={(e) => onNotesChange(e.target.value)}
                  />
                </div>
              )}
            </>
          )}

          {sites.length > 0 && (
            <section className="today-block" aria-labelledby="today-h">
              <div className="row-between">
                <h2 id="today-h">Today</h2>
                {totalMs > 0 && <span className="muted">{(totalMs / 3600000).toFixed(1)} hrs logged</span>}
              </div>
              {timeline.length > 0 ? (
                <ol className="timeline">
                  {timeline.map((t) => (
                    <li key={t.key}>
                      <span>{t.label}</span>
                      <span className="muted">{t.time}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="muted" style={{ margin: 0 }}>No visits yet today.</p>
              )}
            </section>
          )}

          {sites.length > 0 && !leaveToday && !anyVisitToday && (
            <button className="link leave-link" onClick={() => setSheet("leave")}>
              Not working today? Mark day off or leave
            </button>
          )}
        </>
      )}

      {tab === "history" && (
        <div>
          <h2 className="page-title">History</h2>
          <p className="muted page-sub">Your last 30 days</p>
          {historyRows === null && (
            <p className="muted">{isOffline ? "History needs a connection. It will load when you're back online." : "Loading…"}</p>
          )}
          {historyRows && historyRows.length === 0 && <p className="muted">No activity in the last 30 days.</p>}
          {historyRows && historyRows.map((row) => (
            <section className="history-entry" key={row.dayStr}>
              <h3 className="history-day">{row.date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</h3>
              <ul className="timeline">
                {row.leave && (
                  <li>
                    <span>{REASON_LABELS[row.leave.reason]}{row.leave.note ? <span className="muted"> · {row.leave.note}</span> : null}</span>
                  </li>
                )}
                {row.visits.map((v, i) => (
                  <li key={i}>
                    <span>{v.name}</span>
                    <span className="muted">
                      {v.checkIn ? fmtTime(v.checkIn) : "—"} – {v.checkOut ? fmtTime(v.checkOut) : "—"}
                      {v.checkIn && v.checkOut ? ` · ${fmtHrs(v.checkIn, v.checkOut)} hrs` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {tab === "profile" && (
        <div>
          <h2 className="page-title">Profile</h2>
          <div className="card">
            <p style={{ fontWeight: 700, marginBottom: 2 }}>{fullName}</p>
            <p className="muted" style={{ marginTop: 0 }}>{email}</p>
            <span className="badge done">{isHrAdmin ? "Admin" : "Coordinator"}</span>
          </div>
          {isHrAdmin && (
            <button className="secondary" style={{ marginBottom: 10 }} onClick={() => router.push("/admin")}>
              Admin pages
            </button>
          )}
          <button className="secondary" onClick={handleLogout}>Log out</button>
        </div>
      )}

      {cameraSteps && (
        <CameraCapture steps={cameraSteps} onDone={onPhotosTaken} onCancel={onCameraCancel} />
      )}

      {toast && <div className="toast" role="status">{toast}</div>}

      {sheet === "select" && (
        <Sheet title="Choose today's site" onClose={() => setSheet(null)}>
            <p className="muted">Pick the site you're visiting. You can't switch once you check in.</p>
            {sites.map((s) => (
              <button
                key={s.location.id}
                className={`reason-option site-option ${selectedLocationId === s.location.id ? "selected" : ""}`}
                aria-pressed={selectedLocationId === s.location.id}
                onClick={() => {
                  setSelectedLocationId(s.location.id);
                  setSheet(null);
                }}
              >
                <span className="so-name">{s.location.name}</span>
                {siteDetail(s) && <span className="so-detail">{siteDetail(s)}</span>}
                {bySite[s.location.id]?.checkOut && <span className="so-detail">Visited today</span>}
              </button>
            ))}
        </Sheet>
      )}

      {sheet === "confirm" && (
        <Sheet title="Check in" onClose={() => setSheet(null)}>
            <p className="muted">{selectedSite?.name}. It takes about a minute.</p>
            <ol className="steps">
              <li><span className="step-num">1</span>Take a selfie</li>
              <li><span className="step-num">2</span>Take a photo of the store front</li>
              <li><span className="step-num">3</span>We save your location</li>
            </ol>
            <div className="sheet-actions">
              <button className="primary" onClick={() => proceedToCapture("check_in")}>Open camera</button>
              <button className="secondary" onClick={() => setSheet(null)}>Cancel</button>
            </div>
        </Sheet>
      )}

      {sheet === "summary" && selectedLocationId && bySite[selectedLocationId]?.checkIn && (
        <Sheet title="Check out" onClose={() => setSheet(null)}>
            <p className="muted">
              {selectedSite?.name} · checked in at {fmtTime(bySite[selectedLocationId].checkIn)}. One selfie and you're done.
            </p>
            <label className="notes-label" htmlFor="summary-notes">Visit notes <span className="muted">(optional)</span></label>
            <textarea
              id="summary-notes"
              placeholder="Stock levels, display issues, anything to report…"
              value={draftNote}
              onChange={(e) => onNotesChange(e.target.value)}
            />
            <div className="sheet-actions">
              <button className="primary sea" onClick={() => proceedToCapture("check_out")}>Take selfie and check out</button>
              <button className="secondary" onClick={() => setSheet(null)}>Cancel</button>
            </div>
        </Sheet>
      )}

      {sheet === "leave" && (
        <Sheet title="Mark Day Off / Leave" onClose={() => { setSheet(null); setError(""); }}>
            <p className="muted">No photo or GPS needed for this.</p>
            {Object.entries(REASON_LABELS).map(([key, label]) => (
              <button
                key={key}
                className={`reason-option ${leaveReason === key ? "selected" : ""}`}
                aria-pressed={leaveReason === key}
                onClick={() => setLeaveReason(key)}
              >
                {label}
              </button>
            ))}
            <label className="notes-label" htmlFor="leave-note">Note <span className="muted">(optional)</span></label>
            <textarea
              id="leave-note"
              placeholder="Anything HR should know?"
              value={leaveNote}
              onChange={(e) => setLeaveNote(e.target.value)}
            />
            {error && <div className="error-box" role="alert">{error}</div>}
            <div className="sheet-actions">
              <button className="primary" disabled={busy} onClick={handleSubmitLeave}>
                {busy ? "Saving…" : "Submit"}
              </button>
              <button className="secondary" onClick={() => { setSheet(null); setError(""); }}>Cancel</button>
            </div>
        </Sheet>
      )}

      <nav className="bottom-nav" aria-label="Main">
        <button className={tab === "home" ? "active" : ""} aria-current={tab === "home" ? "page" : undefined} onClick={() => setTab("home")}>
          <IconHome /> Home
        </button>
        <button className={tab === "history" ? "active" : ""} aria-current={tab === "history" ? "page" : undefined} onClick={() => setTab("history")}>
          <IconHistory /> History
        </button>
        <button className={tab === "profile" ? "active" : ""} aria-current={tab === "profile" ? "page" : undefined} onClick={() => setTab("profile")}>
          <IconProfile /> Profile
        </button>
      </nav>
    </div>
  );
}
