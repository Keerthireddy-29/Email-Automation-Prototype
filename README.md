# Maritime Desk – Complete Real-Time Email & RFQ Platform

## Architecture
- **Frontend (`frontend/`)**: React + Vite + Tailwind CSS UI connected to `/api/*`
- **Backend (`backend/`)**: Python FastAPI + SQLite (`maritime_desk.db`) + 5-second Gmail IMAP Background Worker + Real Gmail SMTP Dispatch

---

## Step-by-Step Setup (Git Bash)

### 1. Start the Python FastAPI Backend
```bash
cd backend
cp .env.example .env
# Edit .env and paste your 16-character Google App Password for omkeerthireddy@gmail.com
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

### 2. Start the React Frontend (in a second Git Bash terminal)
```bash
cd frontend
npm install
npm run dev
```

### 3. Open in Browser
- Navigate to **http://localhost:5173**
- Login with **`omkeerthireddy@gmail.com`** and password **`Maritime@2026`**
