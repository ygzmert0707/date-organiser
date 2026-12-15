import type { NextConfig } from 'next';
const config: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
  devIndicators: false,
  outputFileTracingIncludes: {
    '/api/setup/schema': ['./supabase/schema.sql'],
  },
  outputFileTracingExcludes: {
    '/*': ['./.date-organiser/**/*'],
  },
};
export default config;
