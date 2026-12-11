# Absensi Mahasiswa Magang (RFID + Face Recognition)

Sistem pencatatan kehadiran mahasiswa magang BPJS Ketenagakerjaan yang menggabungkan pemindaian kartu RFID (via MQTT), verifikasi wajah berbasis InsightFace, dan penyimpanan data realtime di Supabase.

## Fitur Utama
- **Verifikasi Ganda (RFID + Wajah):** Membaca UID kartu RFID lewat broker MQTT lalu memverifikasi wajah peserta melalui layanan `face-api` (FastAPI + InsightFace `buffalo_l` + cosine similarity).
- **Dashboard Web Interaktif:** Antarmuka React 19 + Vite + Tailwind CSS untuk memantau status kehadiran peserta secara langsung.
- **Integrasi Database:** Pencatatan kehadiran dan data peserta tersimpan di Supabase.

## Struktur Proyek
- `src/` : Aplikasi frontend React + Vite (`App.jsx`, `attendance.js`, `supabase.js`).
- `face-api/` : Microservice Python FastAPI untuk ekstraksi embedding wajah dan endpoint `POST /verify-face`.

## Teknologi
- **Frontend:** React 19, Vite, Tailwind CSS, MQTT.js, Supabase JS, Lucide React
- **Face API:** Python, FastAPI, Uvicorn, InsightFace, ONNX Runtime, OpenCV, NumPy

## Menjalankan Secara Lokal

### Frontend
```bash
npm install
npm run dev
```

### Face Recognition API
```bash
cd face-api
pip install -r requirements.txt
uvicorn main:app --reload
```

Salin `.env.example` menjadi `.env` dan isi konfigurasi Supabase/MQTT serta variabel `FACE_DATABASE_PATH` bila diperlukan.
