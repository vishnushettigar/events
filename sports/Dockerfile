# Stage 1: build the static frontend
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# VITE_* values are baked in at build time
ARG VITE_API_BASE_URL=https://www.shettigarevents.com
ARG VITE_API_VERSION=/api
ARG VITE_DEBUG_MODE=false
ARG VITE_LOG_LEVEL=error
ARG VITE_SHOW_ERROR_DETAILS=false
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL \
    VITE_API_VERSION=$VITE_API_VERSION \
    VITE_DEBUG_MODE=$VITE_DEBUG_MODE \
    VITE_LOG_LEVEL=$VITE_LOG_LEVEL \
    VITE_SHOW_ERROR_DETAILS=$VITE_SHOW_ERROR_DETAILS
RUN npm run build

# Stage 2: nginx serving the build (nginx.conf is mounted by compose)
FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY 50x.html /usr/share/nginx/html/50x.html
