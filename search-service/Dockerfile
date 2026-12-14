FROM node:22-alpine
WORKDIR /app
COPY requirements.txt ./
RUN apk add --no-cache python3 py3-pip && python3 -m venv /opt/reader \
    && /opt/reader/bin/pip install --no-cache-dir -r requirements.txt
ENV SEARCH_READER_PYTHON=/opt/reader/bin/python
COPY --chown=node:node *.mjs *.py package.json ./
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8092
CMD ["node", "--experimental-sqlite", "server.mjs"]
