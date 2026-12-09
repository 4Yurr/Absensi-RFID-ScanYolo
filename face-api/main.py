import os
import pickle
from pathlib import Path

import cv2
import numpy as np
from fastapi import FastAPI, File, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from insightface.app import FaceAnalysis

app = FastAPI()

allowed_origins = [
    origin.strip()
    for origin in os.getenv(
        "FACE_API_ALLOWED_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,"
        "https://absensi-rfid-facerecognition.vercel.app",
    ).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

database_path = Path(
    os.getenv(
        "FACE_DATABASE_PATH",
        str(Path(__file__).with_name("database_wajah_bpjstk_45kelas.pkl")),
    )
)
if not database_path.is_file():
    raise FileNotFoundError(
        f"Face embedding database not found: {database_path}. "
        "Set FACE_DATABASE_PATH to the database file."
    )

with database_path.open("rb") as f:
    database_wajah = pickle.load(f)

# 2. Inisialisasi InsightFace (CPUExecutionProvider aman untuk semua laptop)
face_app = FaceAnalysis(name="buffalo_l", providers=["CPUExecutionProvider"])
face_app.prepare(ctx_id=0, det_size=(640, 640))

THRESHOLD = 0.50  # Sesuaikan dengan nilai Min Similarity saat uji di Colab

@app.get("/")
def root():
    return {"status": "online", "total_mahasiswa": len(database_wajah)}

@app.post("/verify-face")
async def verify_face(file: UploadFile = File(...)):
    contents = await file.read()
    nparr = np.frombuffer(contents, np.uint8)
    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)

    if img is None:
        return {"matched": False, "message": "Gambar tidak valid"}

    faces = face_app.get(img)
    if len(faces) == 0:
        return {"matched": False, "message": "Wajah tidak terdeteksi"}

    # Ambil wajah terbesar di depan kamera
    face = sorted(
        faces,
        key=lambda x: (x.bbox[2] - x.bbox[0]) * (x.bbox[3] - x.bbox[1]),
        reverse=True,
    )[0]
    emb_kamera = face.normed_embedding

    # Hitung cosine similarity ke seluruh data embedding.
    best_npm = None
    best_score = -1.0

    for npm, data in database_wajah.items():
        score = float(np.dot(emb_kamera, data["embedding"]))
        if score > best_score:
            best_score = score
            best_npm = npm

    if best_score >= THRESHOLD and best_npm is not None:
        mahasiswa = database_wajah[best_npm]
        return {
            "matched": True,
            "npm": mahasiswa["npm"],
            "nama": mahasiswa["nama"],
            "similarity": round(best_score, 4),
        }

    return {
        "matched": False,
        "message": "Wajah tidak dikenali",
        "similarity": round(best_score, 4),
    }
