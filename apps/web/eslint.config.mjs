import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';

const config = [
  { ignores: ['.next/**', 'node_modules/**', 'test-results/**', 'next-env.d.ts', 'playwright-report/**'] },
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    rules: {
      // The codebase types API payloads as `any` pervasively; surface as warnings until they get real types.
      '@typescript-eslint/no-explicit-any': 'warn',
      // React Compiler-oriented rules from eslint-plugin-react-hooks v7. The existing components predate them
      // (state reset in effects, inline helper components, Date.now() in render); fixing each means restructuring
      // components, so they are reported as warnings to be burned down separately.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/static-components': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/refs': 'warn',
    },
  },
];

export default config;
