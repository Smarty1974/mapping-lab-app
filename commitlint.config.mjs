/** @type {import('@commitlint/types').UserConfig} */
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // Scope ammessi: workspace e aree trasversali del monorepo.
    'scope-enum': [2, 'always', ['web', 'api', 'cobol', 'model', 'engine', 'codegen', 'tsconfig', 'deps', 'docker', 'deploy', 'release', 'ci', 'repo']],
  },
};
