# Research Rover — Installation & Setup Guide

This guide walks through setting up, configuring, running, and verifying **Research Rover** on a local machine using the exact configuration in this repository.

---

## 1. System Prerequisites & Verified Versions

| Requirement | Recommended / Verified | Notes |
| :--- | :--- | :--- |
| **Operating System** | Windows 10 / 11 (64-bit) | macOS and Linux equivalents are included below |
| **Python** | **Python 3.12** (64-bit) | Required for pre-built wheels for `faiss-cpu==1.11.0`, `torch==2.7.0`, `sentence-transformers==4.1.0`, and `hdbscan==0.8.40` (32-bit Python is unsupported; Python 3.13+ may fail wheel resolution) |
| **Node.js & npm** | Node.js **18+ LTS / 20+ LTS** + `npm` 9+ | Required for React 19, TypeScript 5.7, and Vite 6 (`frontend/package.json`) |
| **Git** | Git 2.30+ | Required for cloning (optional if downloading ZIP from GitHub) |
| **RAM** | 8 GB minimum (**16 GB recommended**) | Needed when loading `all-mpnet-base-v2` and MedCPT encoders into memory |
| **Disk Space** | **5+ GB free space** | Accommodates Python `.venv`, `node_modules`, and local HuggingFace model caches (`~/.cache/huggingface`) |
| **Internet Access** | Required on first run & live searches | Needed to download packages/model weights and query PubMed, OpenAlex, and Google Gemini |

### Cached AI Models (Downloaded Automatically on First Run)
The backend initializes these models in the background (`backend/app/core/config.py`):
- **Embeddings:** `all-mpnet-base-v2`
- **Semantic Re-ranking (MedCPT):** `ncbi/MedCPT-Query-Encoder` and `ncbi/MedCPT-Article-Encoder` (if `RERANK_ENABLED=True`)

---

## 2. Step 1 — Clone the Repository

### Option A: Clone with Git (Recommended)
Open Windows PowerShell (or Terminal on macOS/Linux) in your workspace folder and run:

```powershell
git clone https://github.com/Akashdeep4565/Research_Rover.git
cd Research_Rover
```

### Option B: Download ZIP
1. Open the GitHub repository in your browser.
2. Click **Code → Download ZIP**.
3. Extract the archive to a local folder (for example, `E:\Research_Rover`).
4. Open PowerShell or Terminal inside that extracted folder.

---

## 3. Step 2 — Backend Setup (Python Virtual Environment & Dependencies)

Navigate into the `backend/` directory and create an isolated Python 3.12 virtual environment.

### Windows (PowerShell)
```powershell
cd backend
py -3.12 -m venv .venv
.venv\Scripts\activate
```

> **PowerShell Execution Policy Note:** If `.venv\Scripts\Activate.ps1` is blocked, allow local scripts once for your user:
> ```powershell
> Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
> ```

### macOS / Linux
```bash
cd backend
python3.12 -m venv .venv
source .venv/bin/activate
```

### Install Backend Packages
With `.venv` activated, install all pinned dependencies from `backend/requirements.txt`:

```powershell
python -m pip install --upgrade pip
pip install -r requirements.txt
```

*(Alternatively, if you use `uv`: `uv pip install -r requirements.txt`.)*

---

## 4. Step 3 — Environment Configuration (`backend/.env`)

Copy `backend/.env.example` to `backend/.env`:

```powershell
# Windows PowerShell (inside backend/)
Copy-Item .env.example .env
```

```bash
# macOS / Linux (inside backend/)
cp .env.example .env
```

Edit `backend/.env` and add your keys. **Never commit `backend/.env` to Git.**

### Environment Variables Reference (`backend/.env.example` & `backend/app/core/config.py`)

| Variable | Required? | Default / Example | Purpose |
| :--- | :--- | :--- | :--- |
| `GOOGLE_GENAI_API_KEY` | **Required for AI Chat** | `"your_gemini_api_key"` | Google Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey) for RAG chat synthesis |
| `EMAIL` | **Recommended** | `"your_email"` | Contact email sent in NCBI E-utilities headers per PubMed API guidelines |
| `PUBMED_API_KEY` | Optional | `"your_pubmed_api_key"` | Personal [NCBI PubMed API key](https://support.nlm.nih.gov/kbArticle/?pn=KA-05317); increases rate limit from 3 to 10 requests/second |
| `OPENALEX_API_KEY` | Optional | `""` | Optional OpenAlex API key for higher-throughput scholarly queries |
| `GEMINI_MODEL` | Optional | `gemini-2.5-flash` | Gemini model ID used by the chat service |
| `DATA_FOLDER` | Optional | `<repo>/data` | Directory where CSV datasets, metadata sidecars, FAISS indexes, and SQLite DB are stored |
| `DATABASE_NAME` | Optional | `research_rover_chat.db` | SQLite database filename created inside `DATA_FOLDER` for persistent chat history |

---

## 5. Step 4 — Frontend Setup (Node.js & Vite)

Open a terminal in the `frontend/` directory and install dependencies:

```powershell
cd frontend
npm install
```

### Frontend Proxy & API Configuration
- `frontend/vite.config.ts` runs the Vite dev server on **port `3000`** (`http://localhost:3000`) and proxies `/api` requests to `http://localhost:8000`.
- `frontend/src/services/api.ts` defaults `VITE_API_BASE_URL` to `http://localhost:8000/api/v1` (customizable via `frontend/.env` if hosting on a different backend URL).

---

## 6. Step 5 — Running the Application

Run the backend and frontend in **two separate terminals**:

### Terminal 1 — Backend Server (Port `8000`)
```powershell
cd backend
.venv\Scripts\activate
python -m uvicorn main:app --host 0.0.0.0 --port 8000
```
*(Add `--reload` during development if you want automatic reloads on Python file edits.)*

### Terminal 2 — Frontend Dev Server (Port `3000`)
```powershell
cd frontend
npm run dev
```

Once both servers are running, open **http://localhost:3000** in your browser.

---

## 7. Step 6 — Verification & Health Checks

1. **Backend Health Endpoint:** Open `http://localhost:8000/health` in your browser or run:
   ```powershell
   curl http://localhost:8000/health
   ```
   Confirm `"status": "healthy"` and `"api": "online"`.
2. **Interactive API Docs (Swagger UI):** Open `http://localhost:8000/docs` to inspect and test REST endpoints.
3. **Database Initialization:** Confirm `data/research_rover_chat.db` is created automatically on startup inside the `data/` directory.
4. **Frontend Status:** Open `http://localhost:3000` and verify the top navigation bar displays **Online**.
5. **Run Backend Unit Tests:**
   ```powershell
   cd backend
   .venv\Scripts\activate
   pytest
   ```

---

## 8. Step 7 — Troubleshooting Common Setup Issues

### 1. `faiss-cpu` or `hdbscan` fails to install on Python 3.13 / 3.14
- **Cause:** Pre-built binary wheels for `faiss-cpu==1.11.0`, `torch==2.7.0`, or `hdbscan==0.8.40` may not exist for Python 3.13/3.14.
- **Fix:** Recreate the virtual environment using **Python 3.12** (`py -3.12 -m venv .venv`), activate it, and re-run `pip install -r requirements.txt`.

### 2. `ModuleNotFoundError: No module named 'uvicorn'` or `'fastapi'`
- **Cause:** Commands were run with the global Python interpreter instead of `backend/.venv`.
- **Fix:** Ensure `.venv\Scripts\activate` (Windows) or `source .venv/bin/activate` (macOS/Linux) is active in your terminal before running `python -m uvicorn main:app ...`.

### 3. Slow first startup or model download
- **Cause:** On first launch, `model_manager.py` downloads `all-mpnet-base-v2` and the MedCPT re-ranking models from HuggingFace in the background.
- **Fix:** Allow a few minutes on initial startup with an active internet connection. Subsequent startups load from the local HuggingFace cache.

### 4. AI Chat returns authentication or quota errors
- **Cause:** `GOOGLE_GENAI_API_KEY` in `backend/.env` is missing, invalid, or has hit its daily free-tier quota.
- **Fix:** Verify `GOOGLE_GENAI_API_KEY` in `backend/.env`, restart the backend server so settings reload, or wait for quota reset / upgrade your Gemini API plan.

### 5. Port `8000` or `3000` already in use
- **Cause:** A previous Uvicorn or Vite process is still running.
- **Fix (Windows PowerShell):**
  ```powershell
  Get-NetTCPConnection -LocalPort 8000 | Select-Object OwningProcess
  Stop-Process -Id <PID> -Force
  ```
  Repeat for port `3000` if needed.
