import { useCallback, useEffect, useRef, useState } from "react";
import mqtt from "mqtt";
import {
  AlertCircle,
  AlertTriangle,
  BadgeCheck,
  CalendarDays,
  Check,
  CheckCircle2,
  Download,
  IdCard,
  LogIn,
  LogOut,
  LoaderCircle,
  Radio,
  Search,
  Settings2,
  ShieldCheck,
  Trash2,
  UserRoundPlus,
  X,
} from "lucide-react";
import {
  isAttendanceCoolingDown,
  normalizeUid,
  toCsvCell,
} from "./attendance.js";
import { supabase, supabaseConfigError } from "./supabase.js";

const FACE_API_URL = (
  import.meta.env.VITE_FACE_API_URL || "http://localhost:8000"
).replace(/\/+$/, "");

const STORAGE_KEYS = {
  broker: "bpjstk-attendance-broker",
};

const DEFAULT_CONFIG = {
  host: "wss://broker.hivemq.com:8884/mqtt",
  prefix: "bpjstk/magang/rfid",
};

function readStoredBroker() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.broker);
    if (raw === null) return { value: DEFAULT_CONFIG, issue: "" };
    const value = JSON.parse(raw);
    if (
      !value ||
      typeof value.host !== "string" ||
      typeof value.prefix !== "string"
    ) {
      throw new Error("Format pengaturan broker tidak sesuai.");
    }
    return { value, issue: "" };
  } catch (error) {
    console.error("Tidak dapat membaca pengaturan broker dari localStorage.", error);
    return {
      value: DEFAULT_CONFIG,
      issue: "Pengaturan broker lokal tidak dapat dibaca. Data lama tidak ditimpa.",
    };
  }
}

function localDateKey(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function formatClock(date) {
  return new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "Asia/Jakarta",
  }).format(date);
}

function formatDate(date) {
  return new Intl.DateTimeFormat("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  }).format(date);
}

function formatTapTime(log) {
  return new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "Asia/Jakarta",
  }).format(new Date(log.timestamp));
}

function makeClientId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return `magang-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  }
  return `magang-${Math.random().toString(36).slice(2, 14)}`;
}

function mapStudent(row) {
  return {
    id: row.id,
    uid: row.uid,
    name: row.nama ?? row.name ?? "",
    nim: row.nim ?? "",
    university: row.universitas ?? row.university ?? "",
    division: row.divisi ?? row.division ?? "",
  };
}

function mapAttendance(row) {
  return {
    id: row.id,
    date: row.tap_date,
    timestamp: row.tap_time,
    uid: row.uid,
    name: row.nama,
    university: row.universitas,
    division: row.divisi,
    deviceId: row.device_id,
    status: row.status === "check_in" ? "Check-In" : "Check-Out",
  };
}

function compareTapTime(a, b) {
  return new Date(b.timestamp) - new Date(a.timestamp);
}

function AttendanceApp({ session, onLogout, authError }) {
  const [brokerData] = useState(readStoredBroker);
  const [registrants, setRegistrants] = useState([]);
  const [logs, setLogs] = useState([]);
  const [config, setConfig] = useState(brokerData.value);
  const [storageIssue, setStorageIssue] = useState(brokerData.issue);
  const [databaseState, setDatabaseState] = useState("connecting");
  const [databaseError, setDatabaseError] = useState("");
  const [dataLoading, setDataLoading] = useState(true);
  const [databaseRetry, setDatabaseRetry] = useState(0);
  const [activePage, setActivePage] = useState("rfid");
  const [activeDialog, setActiveDialog] = useState(null);
  const [registerUid, setRegisterUid] = useState("");
  const [registerError, setRegisterError] = useState("");
  const [registering, setRegistering] = useState(false);
  const [deletingStudentId, setDeletingStudentId] = useState(null);
  const [settingsDraft, setSettingsDraft] = useState(DEFAULT_CONFIG);
  const [settingsError, setSettingsError] = useState("");
  const [search, setSearch] = useState("");
  const [selectedDate, setSelectedDate] = useState(() => localDateKey(new Date()));
  const [clock, setClock] = useState(() => new Date());
  const [mqttState, setMqttState] = useState("reconnecting");
  const [mqttError, setMqttError] = useState("");
  const [deviceState, setDeviceState] = useState("offline");
  const [deviceId, setDeviceId] = useState("");
  const [latestScan, setLatestScan] = useState(null);
  const [notice, setNotice] = useState(null);
  const [faceStream, setFaceStream] = useState(null);
  const [faceStarting, setFaceStarting] = useState(false);
  const [faceStatus, setFaceStatus] = useState(
    "Kamera belum aktif. Tekan Mulai Scan untuk memulai.",
  );
  const [faceError, setFaceError] = useState("");
  const [faceRecognized, setFaceRecognized] = useState(null);

  const clientRef = useRef(null);
  const dialogRef = useRef(null);
  const audioRef = useRef(null);
  const faceStreamRef = useRef(null);
  const faceVideoRef = useRef(null);
  const faceCanvasRef = useRef(null);
  const faceCooldownsRef = useRef(new Map());
  const faceScanInFlightRef = useRef(false);
  const registrantsRef = useRef(registrants);
  const configRef = useRef(config);
  const dialogStateRef = useRef(activeDialog);
  const scanHandlerRef = useRef(() => {});

  registrantsRef.current = registrants;
  configRef.current = config;
  dialogStateRef.current = activeDialog;

  const showNotice = useCallback((type, title, message) => {
    setNotice({ type, title, message });
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!activeDialog) {
      if (dialogRef.current?.open) dialogRef.current.close();
      return;
    }
    if (dialogRef.current && !dialogRef.current.open) {
      dialogRef.current.showModal();
    }
  }, [activeDialog]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 5200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (storageIssue) return;
    try {
      window.localStorage.setItem(STORAGE_KEYS.broker, JSON.stringify(config));
    } catch (error) {
      console.error("Gagal menyimpan pengaturan broker ke penyimpanan lokal.", error);
      setStorageIssue("Penyimpanan lokal tidak tersedia. Perubahan data belum tersimpan.");
    }
  }, [config, storageIssue]);

  useEffect(() => {
    let disposed = false;
    let snapshotReady = false;
    let queryConnected = false;
    const queuedChanges = [];

    const applyStudentChange = (change) => {
      if (change.eventType === "DELETE") {
        setRegistrants((current) =>
          current.filter((student) => student.id !== change.old.id),
        );
        return;
      }
      if (!change.new?.id) return;
      const student = mapStudent(change.new);
      setRegistrants((current) => [
        student,
        ...current.filter((entry) => entry.id !== student.id),
      ]);
    };

    const applyAttendanceChange = (change) => {
      if (change.eventType === "DELETE") {
        setLogs((current) => current.filter((entry) => entry.id !== change.old.id));
        return;
      }
      if (!change.new?.id) return;
      const entry = mapAttendance(change.new);
      setLogs((current) => {
        const remaining = current.filter((item) => item.id !== entry.id);
        return entry.date === selectedDate
          ? [entry, ...remaining].sort(compareTapTime)
          : remaining;
      });
    };

    const handleChange = (change, apply) => {
      if (disposed) return;
      if (!snapshotReady) {
        queuedChanges.push([change, apply]);
        return;
      }
      apply(change);
    };

    const channel = supabase
      .channel(`attendance-${session.user.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "students" },
        (change) => handleChange(change, applyStudentChange),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "attendance_logs" },
        (change) => handleChange(change, applyAttendanceChange),
      )
      .subscribe((status, error) => {
        if (disposed) return;
        if (status === "SUBSCRIBED") {
          if (queryConnected) setDatabaseState("connected");
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          setDatabaseState("disconnected");
          setDatabaseError(
            error?.message ||
              "Koneksi realtime Supabase terputus. Muat ulang untuk mencoba kembali.",
          );
        }
      });

    const loadData = async () => {
      setDataLoading(true);
      setDatabaseError("");
      setDatabaseState("connecting");
      try {
        let attendanceQuery = supabase
          .from("attendance_logs")
          .select("*")
          .order("tap_time", { ascending: false });
        if (selectedDate) {
          attendanceQuery = attendanceQuery.eq("tap_date", selectedDate);
        }
        const [studentsResult, attendanceResult] = await Promise.all([
          supabase.from("students").select("*").order("created_at", { ascending: false }),
          attendanceQuery,
        ]);
        if (disposed) return;

        if (studentsResult.error || attendanceResult.error) {
          const error = studentsResult.error || attendanceResult.error;
          throw error;
        }

        setRegistrants((studentsResult.data || []).map(mapStudent));
        setLogs((attendanceResult.data || []).map(mapAttendance));
        queryConnected = true;
        setDatabaseState("connected");
        snapshotReady = true;
        queuedChanges.splice(0).forEach(([change, apply]) => apply(change));
      } catch (error) {
        if (disposed) return;
        console.error("Gagal memuat data dari Supabase.", error);
        queryConnected = false;
        setDatabaseState("disconnected");
        setDatabaseError(`Data Supabase gagal dimuat: ${error.message}`);
        snapshotReady = true;
        queuedChanges.splice(0).forEach(([change, apply]) => apply(change));
      } finally {
        if (!disposed) setDataLoading(false);
      }
    };

    void loadData();

    return () => {
      disposed = true;
      void supabase.removeChannel(channel);
    };
  }, [databaseRetry, selectedDate, session.user.id]);

  const publishFeedback = useCallback((status) => {
    const client = clientRef.current;
    if (!client?.connected) return;
    const prefix = configRef.current.prefix.trim().replace(/\/+$/, "");
    client.publish(
      `${prefix}/feedback`,
      JSON.stringify({ status }),
      { qos: 1, retain: false },
      (error) => {
        if (error) {
          console.error("Gagal mengirim feedback MQTT.", error);
          setMqttError("Feedback ke perangkat gagal dikirim.");
        }
      },
    );
  }, []);

  const playBeep = useCallback(() => {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      if (!audioRef.current) audioRef.current = new AudioContextClass();
      const context = audioRef.current;
      const beep = () => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = "sine";
        oscillator.frequency.value = 880;
        gain.gain.setValueAtTime(0.08, context.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.14);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start();
        oscillator.stop(context.currentTime + 0.14);
      };
      context.resume().then(beep).catch((error) => {
        console.warn("Bunyi notifikasi tidak tersedia di browser ini.", error);
      });
    } catch (error) {
      console.warn("Bunyi notifikasi tidak tersedia di browser ini.", error);
    }
  }, []);

  const startFaceScan = async () => {
    setFaceError("");
    setFaceRecognized(null);
    setFaceStarting(true);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Browser ini tidak mendukung akses kamera.");
      }
      if (!window.isSecureContext) {
        throw new Error("Kamera memerlukan HTTPS atau localhost.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
      faceStreamRef.current = stream;
      setFaceStream(stream);
      setFaceStatus("Mencari wajah...");
    } catch (error) {
      console.error("Tidak dapat memulai kamera scan wajah.", error);
      setFaceError(error.message || "Kamera tidak dapat diakses.");
      setFaceStatus("Kamera tidak dapat dimulai.");
    } finally {
      setFaceStarting(false);
    }
  };

  const stopFaceScan = () => {
    faceStreamRef.current?.getTracks().forEach((track) => track.stop());
    faceStreamRef.current = null;
    setFaceStream(null);
    setFaceRecognized(null);
    setFaceError("");
    setFaceStatus("Kamera dihentikan.");
  };

  useEffect(
    () => () => {
      faceStreamRef.current?.getTracks().forEach((track) => track.stop());
      faceStreamRef.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!faceStream) return undefined;
    const video = faceVideoRef.current;
    const controller = new AbortController();
    let disposed = false;
    if (video) {
      video.srcObject = faceStream;
      video.play().catch((error) => {
        if (disposed) return;
        console.error("Tidak dapat memutar preview kamera.", error);
        setFaceError("Preview kamera tidak dapat diputar.");
        setFaceStatus("Kamera aktif, tetapi preview gagal diputar.");
      });
    }

    const captureAndVerify = async () => {
      const canvas = faceCanvasRef.current;
      if (
        disposed ||
        faceScanInFlightRef.current ||
        !video ||
        !canvas ||
        video.readyState < 2 ||
        !video.videoWidth
      ) {
        return;
      }
      faceScanInFlightRef.current = true;
      try {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Canvas kamera tidak dapat disiapkan.");
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", 0.85),
        );
        if (!blob) throw new Error("Frame kamera tidak dapat dikonversi.");

        const formData = new FormData();
        formData.append("file", blob, "face.jpg");
        setFaceStatus("Mencari wajah...");
        const response = await fetch(`${FACE_API_URL}/verify-face`, {
          method: "POST",
          body: formData,
          signal: controller.signal,
        });
        const result = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(
            result?.detail || `Verifikasi wajah gagal (${response.status}).`,
          );
        }
        if (!result || typeof result !== "object") {
          throw new Error("Respons verifikasi wajah tidak valid.");
        }
        if (result.matched !== true) {
          setFaceError("");
          setFaceRecognized(null);
          setFaceStatus(result.message || "Wajah tidak dikenali.");
          return;
        }

        const npm =
          typeof result.npm === "string" || typeof result.npm === "number"
            ? String(result.npm).trim()
            : "";
        const nama = typeof result.nama === "string" ? result.nama.trim() : "";
        if (!npm || !nama || !Number.isFinite(result.similarity)) {
          throw new Error("Respons wajah tidak memuat nama, NPM, dan skor valid.");
        }
        const detected = { npm, nama, similarity: result.similarity };
        const detectedMessage =
          `Terdeteksi: ${nama} - ${npm} (Skor: ${result.similarity})`;
        setFaceRecognized(detected);
        setFaceError("");

        if (
          isAttendanceCoolingDown(
            npm,
            faceCooldownsRef.current,
            Date.now(),
          )
        ) {
          setFaceStatus(`${detectedMessage}. Absensi sudah tercatat.`);
          return;
        }

        const student = registrantsRef.current.find(
          (entry) => String(entry.nim).trim() === npm,
        );
        if (!student) {
          setFaceError(
            `NPM ${npm} belum terdaftar pada data mahasiswa di sistem absensi.`,
          );
          setFaceStatus(detectedMessage);
          return;
        }

        const recorded = await scanHandlerRef.current(
          JSON.stringify({ uid: student.uid, device_id: "FACE" }),
        );
        if (recorded) {
          faceCooldownsRef.current.set(npm, Date.now() + 30_000);
        }
        if (disposed) return;
        if (recorded) {
          setFaceStatus(`${detectedMessage}. Absensi berhasil dicatat.`);
        } else {
          setFaceError("Absensi belum tercatat. Periksa status sistem absensi.");
          setFaceStatus(detectedMessage);
        }
      } catch (error) {
        if (disposed || error.name === "AbortError") return;
        console.error("Gagal memverifikasi wajah.", error);
        setFaceError(error.message || "Verifikasi wajah gagal.");
        setFaceStatus("Verifikasi gagal. Periksa koneksi kamera dan backend.");
      } finally {
        faceScanInFlightRef.current = false;
      }
    };

    const timer = window.setInterval(captureAndVerify, 1500);
    void captureAndVerify();
    return () => {
      disposed = true;
      controller.abort();
      window.clearInterval(timer);
      if (video) video.srcObject = null;
    };
  }, [faceStream]);

  useEffect(() => {
    if (activePage === "face" || !faceStream) return;
    faceStreamRef.current?.getTracks().forEach((track) => track.stop());
    faceStreamRef.current = null;
    setFaceStream(null);
    setFaceStatus("Kamera dihentikan.");
  }, [activePage, faceStream]);

  scanHandlerRef.current = async (rawPayload) => {
    let payload;
    try {
      payload =
        typeof rawPayload === "string"
          ? JSON.parse(rawPayload)
          : JSON.parse(rawPayload.toString());
    } catch {
      return false;
    }

    if (
      !payload ||
      typeof payload !== "object" ||
      typeof payload.uid !== "string"
    ) {
      return false;
    }
    const uid = normalizeUid(payload.uid);
    if (!uid) return false;

    const scanDeviceId =
      typeof payload.device_id === "string" && payload.device_id.trim()
        ? payload.device_id.trim()
        : "UNKNOWN";
    if (dialogStateRef.current === "register") {
      setRegisterUid(uid);
      return false;
    }

    const timestamp = new Date();
    try {
      const { data, error } = await supabase.rpc("record_tap", {
        p_uid: uid,
        p_device: scanDeviceId,
      });
      if (error) throw error;

      let result = Array.isArray(data) ? data[0] : data;
      if (typeof result === "string") result = JSON.parse(result);
      if (!result || typeof result !== "object") {
        throw new Error("Respons record_tap tidak valid.");
      }

      const tapTime = result.tap_time ? new Date(result.tap_time) : timestamp;
      if (Number.isNaN(tapTime.getTime())) {
        throw new Error("Waktu tap dari database tidak valid.");
      }

      if (result.result === "ok") {
        if (
          !result.student ||
          !["check_in", "check_out"].includes(result.status)
        ) {
          throw new Error("Data mahasiswa atau status dari record_tap tidak valid.");
        }
        const person = mapStudent({ ...result.student, uid: result.student.uid || uid });
        const status = result.status === "check_in" ? "Check-In" : "Check-Out";
        setLatestScan({
          uid,
          person,
          status,
          time: tapTime,
          deviceId: scanDeviceId,
        });
        showNotice("success", `${status} berhasil`, `${person.name}, ${person.division}`);
        playBeep();
        if (result.first === true) publishFeedback("ok");
        return true;
      }

      if (result.result === "unregistered") {
        setLatestScan({
          uid,
          status: "unregistered",
          time: tapTime,
          deviceId: scanDeviceId,
        });
        showNotice(
          "warning",
          "Kartu belum terdaftar",
          `UID ${uid} belum memiliki data mahasiswa.`,
        );
        if (result.first === true) publishFeedback("unregistered");
        return false;
      }

      throw new Error("record_tap mengembalikan hasil yang tidak dikenal.");
    } catch (error) {
      console.error("Gagal memproses tap melalui RPC record_tap.", error);
      setLatestScan({
        uid,
        status: "error",
        time: timestamp,
        deviceId: scanDeviceId,
        message: error.message || "Tap tidak dapat diproses.",
      });
      showNotice(
        "error",
        "Absensi gagal diproses",
        error.message || "Terjadi kesalahan saat mencatat tap.",
      );
      return false;
    }
  };

  useEffect(() => {
    let client;
    let disposed = false;
    const host = config.host.trim();
    const prefix = config.prefix.trim().replace(/\/+$/, "");

    setMqttState("reconnecting");
    setMqttError("");
    setDeviceState("offline");
    setDeviceId("");

    try {
      client = mqtt.connect(host, {
        clientId: makeClientId(),
        clean: true,
        reconnectPeriod: 3000,
        keepalive: 30,
      });
      clientRef.current = client;

      client.on("connect", () => {
        if (disposed) return;
        setMqttState("connected");
        setMqttError("");
        client.subscribe(
          [`${prefix}/scan`, `${prefix}/status`],
          { qos: 1 },
          (error) => {
            if (error) {
              console.error("Gagal subscribe topik MQTT.", error);
              setMqttError("Gagal berlangganan topik scan dan status.");
            }
          },
        );
      });

      client.on("reconnect", () => {
        if (!disposed) setMqttState("reconnecting");
      });
      client.on("offline", () => {
        if (!disposed) setMqttState("reconnecting");
      });
      client.on("close", () => {
        if (!disposed) setMqttState("reconnecting");
      });
      client.on("error", (error) => {
        console.error("Koneksi broker MQTT bermasalah.", error);
        if (disposed) return;
        setMqttState("reconnecting");
        setMqttError("Broker belum dapat dijangkau. Mencoba menyambungkan kembali.");
      });

      client.on("message", (topic, message) => {
        if (disposed) return;
        if (topic === `${prefix}/scan`) {
          scanHandlerRef.current(message.toString());
          return;
        }
        if (topic !== `${prefix}/status`) return;

        try {
          const statusMessage = JSON.parse(message.toString());
          if (statusMessage.status !== "online" && statusMessage.status !== "offline") {
            return;
          }
          setDeviceState(statusMessage.status);
          setDeviceId(
            typeof statusMessage.device_id === "string"
              ? statusMessage.device_id
              : "",
          );
        } catch {
          return;
        }
      });
    } catch (error) {
      console.error("Tidak dapat memulai koneksi MQTT.", error);
      setMqttState("disconnected");
      setMqttError("Alamat broker tidak valid. Periksa pengaturan koneksi.");
    }

    return () => {
      disposed = true;
      if (client) {
        client.end(true);
      }
      if (clientRef.current === client) clientRef.current = null;
    };
  }, [config.host, config.prefix]);

  const openRegistration = (uid = "") => {
    setRegisterUid(uid);
    setRegisterError("");
    setActiveDialog("register");
  };

  const openSettings = () => {
    setSettingsDraft(config);
    setSettingsError("");
    setActiveDialog("settings");
  };

  const handleRegister = async (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const uid = normalizeUid(formData.get("uid"));
    const person = {
      uid,
      name: String(formData.get("name") || "").trim(),
      nim: String(formData.get("nim") || "").trim(),
      university: String(formData.get("university") || "").trim(),
      division: String(formData.get("division") || "").trim(),
    };

    if (!uid) {
      setRegisterError("UID kartu wajib diisi.");
      return;
    }
    if (registrants.some((entry) => entry.uid === uid)) {
      setRegisterError(`UID ${uid} sudah terdaftar. Gunakan UID yang berbeda.`);
      return;
    }

    setRegistering(true);
    try {
      const { data, error } = await supabase
        .from("students")
        .insert({
          uid,
          nama: person.name,
          nim: person.nim,
          universitas: person.university,
          divisi: person.division,
        })
        .select("*")
        .single();
      if (error) {
        if (error.code === "23505") {
          setRegisterError(`UID ${uid} sudah terdaftar. Gunakan UID yang berbeda.`);
          return;
        }
        throw error;
      }

      const savedStudent = mapStudent(data);
      setRegistrants((current) => [
        savedStudent,
        ...current.filter((entry) => entry.id !== savedStudent.id),
      ]);
      setRegisterError("");
      setActiveDialog(null);
      showNotice(
        "success",
        "Kartu berhasil didaftarkan",
        `${savedStudent.name}, ${uid}`,
      );
    } catch (error) {
      console.error("Gagal mendaftarkan kartu ke Supabase.", error);
      setRegisterError(`Kartu gagal didaftarkan: ${error.message}`);
    } finally {
      setRegistering(false);
    }
  };

  const handleSaveSettings = (event) => {
    event.preventDefault();
    const host = settingsDraft.host.trim();
    const prefix = settingsDraft.prefix.trim().replace(/^\/+|\/+$/g, "");
    let parsedHost;

    try {
      parsedHost = new URL(host);
    } catch {
      setSettingsError("Alamat broker tidak valid. Gunakan alamat WebSocket ws:// atau wss://.");
      return;
    }
    if (parsedHost.protocol !== "ws:" && parsedHost.protocol !== "wss:") {
      setSettingsError("Alamat broker harus menggunakan protokol ws:// atau wss://.");
      return;
    }
    if (
      !prefix ||
      prefix.includes("//") ||
      prefix.split("/").some((part) => part === "+" || part === "#")
    ) {
      setSettingsError("Topic prefix wajib diisi dengan format topik MQTT yang valid.");
      return;
    }

    setConfig({ host, prefix });
    setActiveDialog(null);
    showNotice("success", "Pengaturan disimpan", "Koneksi broker sedang diperbarui.");
  };

  const handleDeleteRegistrant = async (person) => {
    if (!window.confirm(`Hapus kartu ${person.uid} milik ${person.name}?`)) return;
    setDeletingStudentId(person.id);
    try {
      const { error } = await supabase
        .from("students")
        .delete()
        .eq("id", person.id);
      if (error) throw error;
      setRegistrants((current) =>
        current.filter((entry) => entry.id !== person.id),
      );
      showNotice("success", "Kartu dihapus", `${person.uid} tidak lagi terdaftar.`);
    } catch (error) {
      console.error("Gagal menghapus kartu dari Supabase.", error);
      showNotice("error", "Kartu gagal dihapus", error.message);
    } finally {
      setDeletingStudentId(null);
    }
  };

  const filteredRegistrants = registrants.filter((person) => {
    const query = search.trim().toLocaleLowerCase("id-ID");
    return (
      !query ||
      [person.uid, person.name, person.nim, person.university, person.division]
        .join(" ")
        .toLocaleLowerCase("id-ID")
        .includes(query)
    );
  });
  const dailyLogs = logs
    .filter((entry) => !selectedDate || entry.date === selectedDate)
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

  const simulateTap = () => {
    void scanHandlerRef.current(
      JSON.stringify({ uid: "04A2B19C", device_id: "SIMULASI" }),
    );
  };

  const exportCsv = () => {
    if (dailyLogs.length === 0) return;
    const header = ["No", "Waktu", "UID", "Nama", "Universitas", "Divisi", "Status"];
    const rows = dailyLogs.map((entry, index) => [
      index + 1,
      formatTapTime(entry),
      entry.uid,
      entry.name,
      entry.university,
      entry.division,
      entry.status,
    ]);
    const csv = [header, ...rows]
      .map((row) => row.map(toCsvCell).join(","))
      .join("\r\n");
    const url = URL.createObjectURL(
      new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `absensi-magang-${selectedDate || "semua-tanggal"}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const startSettingsInput = (key, value) => {
    setSettingsDraft((current) => ({ ...current, [key]: value }));
    setSettingsError("");
  };

  const statusLabel =
    mqttState === "connected"
      ? "Connected"
      : mqttState === "disconnected"
        ? "Disconnected"
        : "Reconnecting";

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-lockup flex items-center">
          <div className="brand-mark" aria-hidden="true">
            <ShieldCheck size={23} strokeWidth={2} />
          </div>
          <div>
            <h1 className="brand-title">
              Sistem Absensi Mahasiswa Magang — BPJS Ketenagakerjaan
            </h1>
            <p className="brand-subtitle">Absensi kartu RFID dan pemantauan kehadiran</p>
          </div>
        </div>

        <div className="topbar-side">
          <div className="clock-block" aria-label={`${formatDate(clock)}, ${formatClock(clock)}`}>
            <div className="clock-time">{formatClock(clock)} WIB</div>
            <div className="clock-date">{formatDate(clock)}</div>
          </div>
          <div className="connection-row" aria-live="polite">
            <span className="connection-chip" title={config.host}>
              {mqttState === "connected" ? (
                <CheckCircle2 size={14} aria-hidden="true" />
              ) : mqttState === "disconnected" ? (
                <AlertCircle size={14} aria-hidden="true" />
              ) : (
                <Radio size={14} aria-hidden="true" />
              )}
              Broker {statusLabel}
            </span>
            <span
              className="device-chip"
              title={deviceId || "Menunggu pesan status perangkat"}
            >
              {deviceState === "online" ? (
                <CheckCircle2 size={14} aria-hidden="true" />
              ) : (
                <AlertCircle size={14} aria-hidden="true" />
              )}
              ESP32 {deviceState === "online" ? "Online" : "Offline"}
            </span>
            <span className={`database-chip ${databaseState}`}>
              {databaseState === "connected" ? (
                <CheckCircle2 size={14} aria-hidden="true" />
              ) : databaseState === "connecting" ? (
                <Radio size={14} aria-hidden="true" />
              ) : (
                <AlertCircle size={14} aria-hidden="true" />
              )}
              Database{" "}
              {databaseState === "connected"
                ? "Terhubung"
                : databaseState === "connecting"
                  ? "Menghubungkan"
                  : "Terputus"}
            </span>
            <button
              className="icon-button"
              type="button"
              onClick={openSettings}
              aria-label="Pengaturan broker MQTT"
              title="Pengaturan broker MQTT"
            >
              <Settings2 size={17} />
            </button>
            <button
              className="button secondary small logout-button"
              type="button"
              onClick={onLogout}
            >
              <LogOut size={14} />
              Keluar
            </button>
          </div>
          {mqttError && <p className="field-error">{mqttError}</p>}
        </div>
      </header>

      <nav className="page-nav" aria-label="Menu absensi">
        <button
          className="nav-tab"
          type="button"
          aria-current={activePage === "face" ? "page" : undefined}
          onClick={() => setActivePage("face")}
        >
          <ShieldCheck size={17} />
          Absensi Scan Wajah
        </button>
        <button
          className="nav-tab"
          type="button"
          aria-current={activePage === "rfid" ? "page" : undefined}
          onClick={() => {
            setActivePage("rfid");
            stopFaceScan();
          }}
        >
          <IdCard size={17} />
          Absensi Kartu RFID
        </button>
      </nav>

      {storageIssue && (
        <div className="inline-notice" role="alert">
          <AlertTriangle size={16} />
          <span>{storageIssue}</span>
        </div>
      )}
      {authError && (
        <div className="inline-notice error" role="alert">
          <AlertCircle size={16} />
          <span>{authError}</span>
        </div>
      )}
      {databaseError && (
        <div className="inline-notice error" role="alert">
          <AlertTriangle size={16} />
          <span>{databaseError}</span>
          <button
            className="button secondary small"
            type="button"
            onClick={() => setDatabaseRetry((value) => value + 1)}
          >
            Coba lagi
          </button>
        </div>
      )}

      {activePage === "face" ? (
        <section className="page-content face-scan" aria-labelledby="face-heading">
          <div className="section-heading face-scan-heading">
            <div>
              <h2 id="face-heading">Absensi Scan Wajah</h2>
              <p>Posisikan wajah di tengah kamera untuk mencatat kehadiran.</p>
            </div>
            <button
              className={`button${faceStream ? " secondary" : ""}`}
              type="button"
              onClick={faceStream ? stopFaceScan : startFaceScan}
              disabled={faceStarting || (!faceStream && dataLoading)}
            >
              {faceStarting
                ? "Membuka kamera..."
                : faceStream
                  ? "Hentikan Kamera"
                  : "Mulai Scan"}
            </button>
          </div>
          <div className="face-scan-layout">
            <div className="panel face-camera-panel">
              {faceStream ? (
                <video
                  ref={faceVideoRef}
                  className="face-camera-preview"
                  autoPlay
                  playsInline
                  muted
                  width="640"
                  height="480"
                  aria-label="Preview kamera wajah"
                />
              ) : (
                <div className="face-camera-placeholder" role="status">
                  Kamera belum aktif
                </div>
              )}
              <canvas
                ref={faceCanvasRef}
                width="640"
                height="480"
                hidden
                aria-hidden="true"
              />
            </div>
            <div className="panel face-result-panel">
              <h3>Status pemindaian</h3>
              <p className="face-scan-status" role="status" aria-live="polite">
                {faceStatus}
              </p>
              {faceRecognized && (
                <dl className="face-person">
                  <div>
                    <dt>Nama</dt>
                    <dd>{faceRecognized.nama}</dd>
                  </div>
                  <div>
                    <dt>NPM</dt>
                    <dd>{faceRecognized.npm}</dd>
                  </div>
                  <div>
                    <dt>Skor kemiripan</dt>
                    <dd>{faceRecognized.similarity}</dd>
                  </div>
                </dl>
              )}
              {faceError && (
                <p className="face-scan-error" role="alert">
                  {faceError}
                </p>
              )}
              <p className="face-api-note">
                Kamera memerlukan izin browser dan koneksi HTTPS selain localhost.
              </p>
            </div>
          </div>
        </section>
      ) : (
        <div className="page-content">
          <section aria-labelledby="monitor-heading">
            <div className="section-heading">
              <div>
                <h2 id="monitor-heading">Monitor tap kartu</h2>
                <p>Pemindaian RFID dan validasi kehadiran secara langsung.</p>
              </div>
            </div>
            <div className="panel monitor-panel">
              <div className="monitor-topline">
                <div className="monitor-label">
                  <Radio size={17} color="var(--color-blue)" />
                  Tap terbaru
                </div>
                <span className="live-label">
                  <Radio size={14} aria-hidden="true" />
                  {mqttState === "connected"
                    ? "Monitor real-time"
                    : "Koneksi broker belum aktif"}
                </span>
              </div>
              <div className="monitor-body">
                <div className="scan-result">
                  <div
                    className={`scan-icon ${
                      latestScan?.status === "unregistered"
                        ? "warning"
                        : latestScan?.status === "error"
                          ? "error"
                        : latestScan
                          ? "success"
                          : ""
                    }`}
                    aria-hidden="true"
                  >
                    {latestScan?.status === "unregistered" ? (
                      <AlertCircle size={23} />
                    ) : latestScan?.status === "error" ? (
                      <AlertCircle size={23} />
                    ) : latestScan ? (
                      <BadgeCheck size={23} />
                    ) : (
                      <IdCard size={23} />
                    )}
                  </div>
                  <div className="scan-copy">
                    {latestScan ? (
                      <>
                        <h3>
                          {latestScan.status === "error"
                            ? "Tap belum diproses"
                            : latestScan.person?.name || "Kartu belum terdaftar"}
                        </h3>
                        <p>
                          UID <span className="uid-code">{latestScan.uid}</span>
                          {latestScan.deviceId && (
                            <span>, perangkat {latestScan.deviceId}</span>
                          )}
                          {latestScan.message && <span> — {latestScan.message}</span>}
                        </p>
                        {latestScan.person && (
                          <div className="scan-details">
                            <span className="scan-detail">
                              <strong>NIM</strong>
                              {latestScan.person.nim}
                            </span>
                            <span className="scan-detail">
                              <strong>Universitas</strong>
                              {latestScan.person.university}
                            </span>
                            <span className="scan-detail">
                              <strong>Divisi</strong>
                              {latestScan.person.division}
                            </span>
                          </div>
                        )}
                        <span
                          className={`status-badge ${
                            latestScan.status === "Check-In"
                              ? "checkin"
                              : latestScan.status === "Check-Out"
                                ? "checkout"
                                : latestScan.status === "error"
                                  ? "error"
                                  : "unregistered"
                          }`}
                        >
                          {latestScan.status === "unregistered" ||
                          latestScan.status === "error" ? (
                            <AlertTriangle size={13} />
                          ) : (
                            <Check size={13} />
                          )}
                          {latestScan.status === "unregistered"
                            ? "Kartu Belum Terdaftar"
                            : latestScan.status === "error"
                              ? "Tap Gagal"
                              : `${latestScan.status} Berhasil`}
                        </span>
                      </>
                    ) : (
                      <>
                        <h3 className="scan-empty-title">Belum ada tap</h3>
                        <p>
                          Tap kartu RFID pada perangkat untuk melihat data
                          kehadiran di sini.
                        </p>
                      </>
                    )}
                  </div>
                </div>
                <div className="monitor-actions">
                  <span className="tap-time">
                    {latestScan
                      ? `${formatDate(latestScan.time)}, ${formatClock(latestScan.time)}`
                      : "Belum ada tap"}
                  </span>
                  {latestScan?.status === "unregistered" ? (
                    <button
                      className="button"
                      type="button"
                      onClick={() => openRegistration(latestScan.uid)}
                    >
                      <UserRoundPlus size={16} />
                      Daftarkan UID Ini
                    </button>
                  ) : (
                    <button
                      className="button"
                      type="button"
                      onClick={simulateTap}
                    >
                      <Radio size={16} />
                      Simulasi Tap Kartu
                    </button>
                  )}
                </div>
              </div>
            </div>
          </section>

          <section className="data-section" aria-labelledby="registrants-heading">
            <div className="section-heading">
              <div>
                <h2 id="registrants-heading">Kartu terdaftar</h2>
                <p>Data pemilik kartu yang digunakan untuk validasi tap.</p>
              </div>
              <div className="section-tools">
                <label className="search-wrap">
                  <span className="sr-only">Cari kartu terdaftar</span>
                  <Search size={15} />
                  <input
                    className="input"
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Cari nama, UID, universitas"
                  />
                </label>
                <button
                  className="button"
                  type="button"
                  onClick={() => openRegistration()}
                >
                  <UserRoundPlus size={16} />
                  Daftarkan kartu
                </button>
              </div>
            </div>
            <div className="panel panel-table">
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">UID kartu</th>
                      <th scope="col">Mahasiswa</th>
                      <th scope="col">Universitas</th>
                      <th scope="col">Divisi</th>
                      <th scope="col">
                        <span className="sr-only">Aksi</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRegistrants.length ? (
                      filteredRegistrants.map((person) => (
                        <tr key={person.uid}>
                          <td>
                            <span className="uid-code">{person.uid}</span>
                          </td>
                          <td>
                            <div className="primary-cell">{person.name}</div>
                            <div className="secondary-cell">{person.nim}</div>
                          </td>
                          <td>{person.university}</td>
                          <td>{person.division}</td>
                          <td>
                            <button
                              className="button secondary small danger"
                              type="button"
                              onClick={() => handleDeleteRegistrant(person)}
                              disabled={deletingStudentId === person.id}
                              aria-label={`Hapus kartu ${person.uid} milik ${person.name}`}
                            >
                              <Trash2 size={14} />
                              Hapus
                            </button>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td className="table-empty" colSpan="5">
                          <strong>
                            {search ? "Tidak ada kartu yang cocok" : "Belum ada kartu terdaftar"}
                          </strong>
                            {dataLoading
                              ? "Memuat daftar mahasiswa dari Supabase..."
                              : databaseError && registrants.length === 0
                                ? "Daftar kartu belum dapat dimuat. Periksa koneksi dan izin database."
                                : search
                                  ? "Coba kata pencarian lain."
                                  : "Daftarkan UID mahasiswa agar tap dapat divalidasi."}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="table-footer">
                <span>
                  {filteredRegistrants.length} dari {registrants.length} kartu
                  terdaftar
                </span>
                <span className="count-pill">{registrants.length}</span>
              </div>
            </div>
          </section>

          <section className="data-section" aria-labelledby="logs-heading">
            <div className="section-heading">
              <div>
                <h2 id="logs-heading">Riwayat absensi</h2>
                <p>Catatan tap harian tersinkron melalui database bersama.</p>
              </div>
              <div className="section-tools">
                <label className="search-wrap">
                  <CalendarDays size={15} />
                  <span className="sr-only">Filter tanggal absensi</span>
                  <input
                    className="input"
                    type="date"
                    value={selectedDate}
                    onChange={(event) => setSelectedDate(event.target.value)}
                    aria-label="Filter tanggal absensi"
                  />
                </label>
                <button
                  className="button secondary csv-button"
                  type="button"
                  onClick={exportCsv}
                  disabled={dailyLogs.length === 0}
                >
                  <Download size={15} />
                  Export CSV
                </button>
              </div>
            </div>
            <div className="panel panel-table">
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">No</th>
                      <th scope="col">Waktu</th>
                      <th scope="col">UID</th>
                      <th scope="col">Nama</th>
                      <th scope="col">Universitas</th>
                      <th scope="col">Divisi</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dailyLogs.length ? (
                      dailyLogs.map((entry, index) => (
                        <tr key={entry.id}>
                          <td>{index + 1}</td>
                          <td className="num">{formatTapTime(entry)}</td>
                          <td>
                            <span className="uid-code">{entry.uid}</span>
                          </td>
                          <td className="primary-cell">{entry.name}</td>
                          <td>{entry.university}</td>
                          <td>{entry.division}</td>
                          <td>
                            <span
                              className={`status-badge ${
                                entry.status === "Check-In" ? "checkin" : "checkout"
                              }`}
                            >
                              {entry.status}
                            </span>
                          </td>
                        </tr>
                      ))
                    ) : dataLoading ? (
                      <tr>
                        <td className="table-empty" colSpan="7">
                          <strong>Memuat riwayat absensi</strong>
                          Mengambil catatan dari Supabase...
                        </td>
                      </tr>
                    ) : databaseError ? (
                      <tr>
                        <td className="table-empty" colSpan="7">
                          <strong>Riwayat belum dapat dimuat</strong>
                          Periksa koneksi dan izin database, lalu coba lagi.
                        </td>
                      </tr>
                    ) : (
                      <tr>
                        <td className="table-empty" colSpan="7">
                          <strong>Tidak ada absensi pada tanggal ini</strong>
                          Tap kartu terdaftar untuk mulai mencatat kehadiran.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="table-footer">
                <span>
                  {dailyLogs.length} catatan pada{" "}
                  {selectedDate
                    ? new Intl.DateTimeFormat("id-ID", {
                        day: "numeric",
                        month: "long",
                        year: "numeric",
                        timeZone: "Asia/Jakarta",
                      }).format(new Date(`${selectedDate}T12:00:00+07:00`))
                    : "semua tanggal"}
                </span>
                <span className="count-pill">{dailyLogs.length}</span>
              </div>
            </div>
          </section>
          <p className="sr-only" aria-live="polite">
            Status broker {statusLabel}. Perangkat ESP32{" "}
            {deviceState === "online" ? "online" : "offline"}.
          </p>
        </div>
      )}

      <dialog
        ref={dialogRef}
        className="modal"
        onClose={() => setActiveDialog(null)}
        onClick={(event) => {
          if (event.target === dialogRef.current) setActiveDialog(null);
        }}
        aria-labelledby={activeDialog === "register" ? "register-title" : "settings-title"}
      >
        {activeDialog === "register" ? (
          <>
            <div className="modal-header">
              <div>
                <h2 id="register-title">Daftarkan kartu RFID</h2>
                <p>UID baru akan digunakan untuk mencatat absensi.</p>
              </div>
              <button
                className="icon-button"
                type="button"
                aria-label="Tutup form"
                onClick={() => setActiveDialog(null)}
              >
                <X size={17} />
              </button>
            </div>
            <form className="modal-content" onSubmit={handleRegister}>
              <div className="field">
                <label htmlFor="register-uid">UID kartu</label>
                <input
                  className="input"
                  id="register-uid"
                  name="uid"
                  value={registerUid}
                  autoFocus
                  aria-invalid={registerError ? "true" : undefined}
                  aria-describedby={registerError ? "register-uid-error" : "register-uid-hint"}
                  onChange={(event) => {
                    setRegisterUid(event.target.value);
                    setRegisterError("");
                  }}
                  placeholder="A1ED4F1B"
                  autoComplete="off"
                  required
                />
                <p
                  className={registerError ? "field-error" : "field-hint"}
                  id={registerError ? "register-uid-error" : "register-uid-hint"}
                  aria-live="polite"
                >
                  {registerError || "UID akan disimpan dalam huruf kapital tanpa pemisah."}
                </p>
              </div>
              <div className="field">
                <label htmlFor="register-name">Nama lengkap</label>
                <input
                  className="input"
                  id="register-name"
                  name="name"
                  autoComplete="name"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="register-nim">NIM / ID magang</label>
                <input
                  className="input"
                  id="register-nim"
                  name="nim"
                  autoComplete="off"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="register-university">Asal universitas</label>
                <input
                  className="input"
                  id="register-university"
                  name="university"
                  autoComplete="organization"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="register-division">Divisi</label>
                <input
                  className="input"
                  id="register-division"
                  name="division"
                  required
                />
              </div>
              <div className="modal-actions">
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => setActiveDialog(null)}
                >
                  Batal
                </button>
                <button className="button" type="submit" disabled={registering}>
                  {registering ? (
                    <LoaderCircle size={15} className="spin" />
                  ) : (
                    <CheckCircle2 size={15} />
                  )}
                  {registering ? "Menyimpan..." : "Simpan kartu"}
                </button>
              </div>
            </form>
          </>
        ) : activeDialog === "settings" ? (
          <>
            <div className="modal-header">
              <div>
                <h2 id="settings-title">Pengaturan broker MQTT</h2>
                <p>Koneksi WebSocket dan prefix topik RFID.</p>
              </div>
              <button
                className="icon-button"
                type="button"
                aria-label="Tutup pengaturan"
                onClick={() => setActiveDialog(null)}
              >
                <X size={17} />
              </button>
            </div>
            <form className="modal-content" onSubmit={handleSaveSettings}>
              <div className="field">
                <label htmlFor="broker-host">Host WebSocket</label>
                <input
                  className="input"
                  id="broker-host"
                  type="url"
                  value={settingsDraft.host}
                  onChange={(event) => startSettingsInput("host", event.target.value)}
                  placeholder="wss://broker.hivemq.com:8884/mqtt"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="broker-prefix">Topic prefix</label>
                <input
                  className="input"
                  id="broker-prefix"
                  value={settingsDraft.prefix}
                  onChange={(event) => startSettingsInput("prefix", event.target.value)}
                  placeholder="bpjstk/magang/rfid"
                  required
                />
                <p className="field-hint">
                  Topik scan, status, dan feedback memakai prefix ini.
                </p>
              </div>
              <div className="warning-note">
                <AlertTriangle size={16} />
                <span>
                  Broker publik tidak aman untuk data asli. Gunakan prefix unik.
                  Untuk produksi, gunakan broker privat dengan username dan
                  password.
                </span>
              </div>
              {settingsError && (
                <p className="field-error" role="alert">
                  {settingsError}
                </p>
              )}
              <div className="modal-actions">
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => setActiveDialog(null)}
                >
                  Batal
                </button>
                <button className="button" type="submit">
                  Simpan pengaturan
                </button>
              </div>
            </form>
          </>
        ) : null}
      </dialog>

      {notice && (
        <div className={`toast ${notice.type}`} role="status">
          {notice.type === "success" ? (
            <CheckCircle2 size={18} />
          ) : notice.type === "warning" ? (
            <AlertTriangle size={18} />
          ) : (
            <AlertCircle size={18} />
          )}
          <div className="toast-message">
            <strong>{notice.title}</strong>
            {notice.message}
          </div>
        </div>
      )}
    </main>
  );
}

function LoginScreen({ busy, error, onSubmit }) {
  const configured = Boolean(supabase);

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="login-title">
        <div className="auth-brand">
          <div className="brand-mark" aria-hidden="true">
            <ShieldCheck size={23} />
          </div>
          <span>BPJS Ketenagakerjaan</span>
        </div>
        <h1 id="login-title">Masuk ke sistem absensi</h1>
        <p className="auth-description">
          Gunakan akun email dan password Supabase untuk melanjutkan.
        </p>
        {supabaseConfigError && (
          <div className="inline-notice error" role="alert">
            <AlertCircle size={16} />
            <span>{supabaseConfigError} Salin .env.example menjadi .env.local, isi nilainya, lalu jalankan ulang Vite.</span>
          </div>
        )}
        {error && (
          <div className="inline-notice error" role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}
        <form className="auth-form" onSubmit={onSubmit}>
          <div className="field">
            <label htmlFor="login-email">Email</label>
            <input
              className="input"
              id="login-email"
              type="email"
              name="email"
              autoComplete="username"
              required
              disabled={!configured || busy}
            />
          </div>
          <div className="field">
            <label htmlFor="login-password">Password</label>
            <input
              className="input"
              id="login-password"
              type="password"
              name="password"
              autoComplete="current-password"
              required
              disabled={!configured || busy}
            />
          </div>
          <button className="button auth-submit" type="submit" disabled={!configured || busy}>
            {busy ? <LoaderCircle size={16} className="spin" /> : <LogIn size={16} />}
            {busy ? "Memeriksa akun..." : "Masuk"}
          </button>
        </form>
        <p className="auth-footnote">
          Akun harus dibuat dan diaktifkan melalui Supabase Auth.
        </p>
      </section>
    </main>
  );
}

function App() {
  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(Boolean(supabase));
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");

  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return undefined;
    }

    let active = true;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession);
      setAuthError("");
      setAuthLoading(false);
    });

    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          setAuthError(`Sesi Supabase gagal dimuat: ${error.message}`);
        } else {
          setSession(data.session);
        }
        setAuthLoading(false);
      })
      .catch((error) => {
        if (!active) return;
        setAuthError(`Sesi Supabase gagal dimuat: ${error.message}`);
        setAuthLoading(false);
      });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  const handleLogin = async (event) => {
    event.preventDefault();
    if (!supabase) return;
    const formData = new FormData(event.currentTarget);
    setAuthBusy(true);
    setAuthError("");
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: String(formData.get("email") || "").trim(),
        password: String(formData.get("password") || ""),
      });
      if (error) throw error;
    } catch (error) {
      setAuthError(`Login gagal: ${error.message}`);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    if (!supabase) return;
    setAuthError("");
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      setSession(null);
    } catch (error) {
      setAuthError(`Logout gagal: ${error.message}`);
    }
  };

  if (authLoading) {
    return (
      <main className="auth-page">
        <div className="auth-loading" role="status">
          <LoaderCircle size={22} className="spin" />
          Memulihkan sesi...
        </div>
      </main>
    );
  }

  if (!session) {
    return <LoginScreen busy={authBusy} error={authError} onSubmit={handleLogin} />;
  }

  return (
    <AttendanceApp
      session={session}
      onLogout={handleLogout}
      authError={authError}
    />
  );
}

export default App;
