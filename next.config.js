/** @type {import('next').NextConfig} */
const nextConfig = {
  webpack: (config, { isServer }) => {
    if (isServer) {
      // simli-client and livekit-client are browser-only (WebRTC)
      // exclude them from server-side bundle completely
      config.externals = [
        ...(Array.isArray(config.externals) ? config.externals : []),
        'simli-client',
        'livekit-client',
      ];
    }
    return config;
  },
};

module.exports = nextConfig;