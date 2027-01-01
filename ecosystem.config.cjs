module.exports = {
  apps: [
    {
      name: 'rasayani-gateway',
      script: './apps/gateway/dist/index.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '512M',
      exp_backoff_restart_delay: 2000,
      restart_delay: 3000,
      watch: false,
      env: {
        NODE_ENV: 'production',
        TZ: 'Asia/Kolkata',
        GATEWAY_HEALTH_PORT: '8080',
      },
      error_file: './logs/gateway-error.log',
      out_file: './logs/gateway-out.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    },
  ],
};
