# Shoebox: the web app plus its FamilySearch download server.
#   podman build -t shoebox .
#   podman run -d --name shoebox -p 127.0.0.1:8642:8642 shoebox      (or ./shoebox.sh start)
# Publish on 127.0.0.1 only: the server can hold a logged-in FamilySearch session.

# Stage 1: fetch the face-model packages (the browser does the face work; no Node at run time).
FROM docker.io/library/node:26-slim AS models
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY tools/get-models.mjs tools/
RUN node tools/get-models.mjs

# Stage 2: a small Python server.
FROM docker.io/library/python:3.15-slim
COPY requirements.txt /tmp/requirements.txt
# getmyancestors asks for a requests with known holes, and for diskcache, which only its own window uses.
RUN pip install --no-cache-dir -r /tmp/requirements.txt \
 && pip install --no-cache-dir --no-deps requests==2.34.2 && pip uninstall -y diskcache \
 && useradd --system --uid 10001 --home-dir /app --shell /usr/sbin/nologin shoebox

WORKDIR /app
# Only what the page needs from the packages: never test photos or family trees.
COPY --from=models /src/node_modules/@vladmandic/human/dist/human.esm.js node_modules/@vladmandic/human/dist/
COPY --from=models /src/node_modules/@vladmandic/human/models/ node_modules/@vladmandic/human/models/
COPY --from=models /src/node_modules/@vladmandic/face-api/dist/face-api.esm.js node_modules/@vladmandic/face-api/dist/
COPY --from=models /src/node_modules/@vladmandic/face-api/model/age_gender_model.bin \
     /src/node_modules/@vladmandic/face-api/model/age_gender_model-weights_manifest.json \
     node_modules/@vladmandic/face-api/model/
COPY --from=models /src/node_modules/onnxruntime-web/dist/ort.wasm.min.mjs \
     /src/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs \
     /src/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm \
     node_modules/onnxruntime-web/dist/
COPY --from=models /src/models/ models/
COPY index.html serve.py fsjobs.py portraits.py ./
COPY css/ css/
COPY js/ js/
COPY img/ img/

USER shoebox
ENV PYTHONUNBUFFERED=1
EXPOSE 8642
CMD ["python", "serve.py", "8642", "--host", "0.0.0.0"]
