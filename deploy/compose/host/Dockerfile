# The Switchyard image plus Pi, for running a host agent in a container.
# PI_VERSION must be in the supported range (docs/compatibility.md).
FROM ghcr.io/justmytwospence/switchyard:0.31.1
ARG PI_VERSION=1.7.0
USER root
RUN npm install -g @earendil-works/pi-coding-agent@${PI_VERSION} && npm cache clean --force
USER node
