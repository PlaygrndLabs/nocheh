# nocheh-finder (ADR-0517): finds secrets in text with fixed rules and OpenAI's Privacy Filter (Apache-2.0), its 4-bit
# ONNX build, so no outside model has to read them. The weights are fetched at build from a pinned revision and checked.
FROM ghcr.io/astral-sh/uv:0.13.7@sha256:96f40d3904aad8d0bd010539001d36c8e2188b981e1334471a90c4a1d93bb490 AS uv
FROM python:3.14.10-slim-trixie@sha256:9aaa474097d094040649f2162a627c0049b408f52138d980916788d80f04802f AS model
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*
ARG MODEL_REVISION=7ffa9a043d54d1be65afb281eddf0ffbe629385b
RUN mkdir -p /opt/finder-model && cd /opt/finder-model && \
    base=https://huggingface.co/openai/privacy-filter/resolve/$MODEL_REVISION && \
    curl -fSL --retry 3 "$base/onnx/model_q4.onnx" -o model_q4.onnx && \
    curl -fSL --retry 3 "$base/onnx/model_q4.onnx_data" -o model_q4.onnx_data && \
    curl -fSL --retry 3 "$base/tokenizer.json" -o tokenizer.json && \
    printf '%s\n' \
      '8f7dee8b46d096f052b359375dfba5d983cc4d18c44a783bf548615c472f8dea  model_q4.onnx' \
      'f30998e28c71c5374cc7e8b7de8f0f83e981592c0c2d652d2ad4928454dbb496  model_q4.onnx_data' \
      '0614fe83cadab421296e664e1f48f4261fa8fef6e03e63bb75c20f38e37d07d3  tokenizer.json' | sha256sum -c -

FROM python:3.14.10-slim-trixie@sha256:9aaa474097d094040649f2162a627c0049b408f52138d980916788d80f04802f
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 UV_PYTHON_DOWNLOADS=never PYTHONPATH=/workspace \
    NOCHEH_FINDER_MODEL=/opt/finder-model
# uv and the list are only mounted for the install, so neither stays in the image.
RUN --mount=type=bind,from=uv,source=/uv,target=/usr/local/bin/uv \
    --mount=type=bind,source=deploy/finder-requirements.txt,target=/tmp/finder-requirements.txt \
    uv pip install --system --python /usr/local/bin/python --require-hashes --no-deps --no-cache -r /tmp/finder-requirements.txt
COPY --from=model --chmod=u=rwX,go=rX /opt/finder-model /opt/finder-model
WORKDIR /workspace
# Readable whatever modes the checkout has. Only the finder's own code: it needs nothing else of Nocheh.
COPY --chmod=u=rwX,go=rX services/__init__.py ./services/__init__.py
COPY --chmod=u=rwX,go=rX services/finder ./services/finder
RUN python -c "import onnxruntime, tokenizers, numpy" && python -m compileall -q /workspace/services
CMD ["python", "-m", "services.finder.server"]
