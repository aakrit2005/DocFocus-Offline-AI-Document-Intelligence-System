# Multi-stage build for Air-Gapped RAG Platform
FROM python:3.10-slim AS builder

# Install system dependencies (Tesseract OCR)
RUN apt-get update && apt-get install -y \
    tesseract-ocr \
    libtesseract-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir --user -r requirements.txt

# Final lightweight image
FROM python:3.10-slim

# Install Tesseract runtime only
RUN apt-get update && apt-get install -y tesseract-ocr && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy installed Python packages from builder
COPY --from=builder /root/.local /root/.local
ENV PATH=/root/.local/bin:$PATH

# Copy application code
COPY . .

# IMPORTANT: You must manually place your downloaded model in ./models/all-MiniLM-L6-v2 
# before building, to ensure true air-gapped operation.
# RUN mkdir -p models && echo "Place all-MiniLM-L6-v2 folder here before docker build"

EXPOSE 8501

# Default command runs the CLI. Change to "streamlit run app.py" when frontend is ready.
CMD ["python", "cli.py"]