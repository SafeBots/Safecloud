# Use "npm run build:native" on Linux for this image's architecture first.
# Keep the entire Git checkout, private keys and developer state out of the build.
FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
RUN groupadd --gid 1000 safecloud && useradd --uid 1000 --gid 1000 --create-home safecloud \
    && install -d -m 0700 -o safecloud -g safecloud /app/local /var/safecloud/chunks
COPY --chmod=0755 dist/native/safecloud-jet /usr/local/bin/safecloud-jet
WORKDIR /app
USER safecloud
RUN safecloud-jet --check-addons
# This is the listener inside the container. Publish only to the intended interface.
ENV SAFECLOUD_HOST=0.0.0.0
EXPOSE 8080
VOLUME ["/app/local", "/var/safecloud/chunks"]
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bash","-ec","exec 3<>/dev/tcp/127.0.0.1/${SAFECLOUD_PORT:-8080}; printf 'GET /Safecloud/health HTTP/1.0\\r\\nHost: localhost\\r\\n\\r\\n' >&3; read -r proto status rest <&3; test \"$status\" = 200"]
ENTRYPOINT ["safecloud-jet"]
