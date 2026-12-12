FROM python:3.13.18-slim-bookworm AS base
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 OMP_THREAD_LIMIT=1 OPENBLAS_NUM_THREADS=1 HOME=/tmp
WORKDIR /opt/worker
RUN groupadd -g 10001 clinic && useradd -u 10001 -g 10001 -M clinic

FROM base AS image
COPY workers/requirements-image.txt requirements.txt
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir -r requirements.txt
COPY workers/worker.py .
USER 10001:10001
ENTRYPOINT ["python", "/opt/worker/worker.py"]

FROM base AS pdf
COPY workers/requirements-pdf.txt requirements.txt
RUN apt-get update && apt-get install -y --no-install-recommends ghostscript tesseract-ocr tesseract-ocr-eng tesseract-ocr-osd qpdf && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir -r requirements.txt
COPY workers/worker.py .
USER 10001:10001
ENTRYPOINT ["python", "/opt/worker/worker.py"]
