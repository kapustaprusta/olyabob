FROM docker.io/library/golang:1.27.1-alpine3.24 AS build
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
COPY migrations ./migrations
RUN CGO_ENABLED=0 go build -trimpath -o /migrate ./cmd/migrate
RUN CGO_ENABLED=0 go build -trimpath -o /server ./cmd/server

FROM docker.io/library/alpine:3.24
COPY --from=build /migrate /usr/local/bin/migrate
COPY --from=build /server /usr/local/bin/server
ENV MEDIA_DIR=/data/media
RUN mkdir -p "$MEDIA_DIR" && chown 10001:10001 "$MEDIA_DIR" && chmod 700 "$MEDIA_DIR"
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/server"]
