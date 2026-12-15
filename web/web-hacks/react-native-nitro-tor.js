export const Tor = {
  daemon: {
    async start() {
      throw new Error("Tor is not available on web");
    },
  },
};

export default {
  Tor,
};
