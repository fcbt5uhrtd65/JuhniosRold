FROM node:20-alpine AS frontend-build

WORKDIR /app

COPY frontend/package*.json ./
RUN npm ci

COPY frontend/ ./

ARG VITE_API_URL=/api/v1
ARG VITE_GOOGLE_CLIENT_ID=
ENV VITE_API_URL=${VITE_API_URL}
ENV VITE_GOOGLE_CLIENT_ID=${VITE_GOOGLE_CLIENT_ID}

RUN npm run build

# Copias WebP livianas de las fotos (foto.png -> foto.png.webp). Los originales
# del repositorio no se tocan; nginx entrega la copia a quien la soporte.
FROM python:3.12-alpine AS images
RUN pip install --no-cache-dir Pillow==11.2.1
COPY nginx/optimize_images.py /optimize_images.py
COPY --from=frontend-build /app/dist /dist
RUN python /optimize_images.py /dist/images

FROM nginx:1.27-alpine

COPY nginx/nginx.prod.conf /etc/nginx/conf.d/default.conf
COPY --from=images /dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/health/ >/dev/null || exit 1
