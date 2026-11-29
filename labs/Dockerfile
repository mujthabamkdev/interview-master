FROM node:24.15.0-bookworm-slim
WORKDIR /opt/lab
RUN npm init -y && npm install --omit=dev --no-audit --no-fund tsx@4.21.0 typescript@6.0.3 rxjs@7.8.2 @angular/core@22.3.0 @angular/compiler@22.3.0
COPY runner.mjs /opt/lab/runner.mjs
USER node
ENTRYPOINT ["node", "--import", "tsx", "/opt/lab/runner.mjs"]
