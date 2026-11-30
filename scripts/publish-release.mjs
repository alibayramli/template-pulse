import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const registry = 'https://registry.npmjs.org';
const artifacts = new URL('../artifacts/', import.meta.url);
const release = JSON.parse(
  await readFile(new URL('release-manifest.json', artifacts), 'utf8'),
);
const publishOrder = [
  'template-pulse-common',
  'template-pulse-node',
  'scaffolder-backend-module-template-pulse',
  'template-pulse-backend',
  'template-pulse',
];

for (const packageName of publishOrder) {
  const name = `@abayramli/backstage-plugin-${packageName}`;
  const entry = release.find(pkg => pkg.name === name);
  if (!entry) throw new Error(`Missing release archive for ${name}`);

  const { filename, version } = entry;
  const archive = new URL(filename, artifacts);
  const packageVersion = `${name}@${version}`;
  const registryUrl = `${registry}/${encodeURIComponent(name)}/${version}`;
  const response = await fetch(registryUrl, {
    signal: AbortSignal.timeout(15_000),
  });

  if (response.ok) {
    const { dist } = await response.json();
    const digest = createHash('sha512')
      .update(await readFile(archive))
      .digest('base64');
    if (dist?.integrity !== `sha512-${digest}`) {
      throw new Error(`Published ${packageVersion} does not match ${filename}`);
    }
    console.log(`Skipping ${packageVersion}, the published archive matches`);
    continue;
  }

  if (response.status !== 404) {
    throw new Error(`Could not check ${packageVersion} on npm (HTTP ${response.status})`);
  }

  const tag = version.includes('-') ? 'next' : 'latest';
  execFileSync(
    'npm',
    [
      'publish',
      fileURLToPath(archive),
      '--access=public',
      `--tag=${tag}`,
      '--provenance',
      `--registry=${registry}`,
    ],
    { stdio: 'inherit' },
  );
}
