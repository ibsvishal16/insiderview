#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Fail closed before a production Windows installer can be built unsigned. */
export function getWindowsSigningLink(environment = process.env) {
  const windowsLink = typeof environment.WIN_CSC_LINK === 'string' ? environment.WIN_CSC_LINK.trim() : '';
  const genericLink = typeof environment.CSC_LINK === 'string' ? environment.CSC_LINK.trim() : '';
  return windowsLink || genericLink;
}

export function verifyWindowsSigningConfig(environment = process.env) {
  if (!getWindowsSigningLink(environment)) {
    throw new Error(
      'Windows code signing is required for pack:installer. Set WIN_CSC_LINK or CSC_LINK in the build environment.',
    );
  }
}

const invokedPath = process.argv[1];
if (invokedPath && fileURLToPath(import.meta.url).toLowerCase() === path.resolve(invokedPath).toLowerCase()) {
  try {
    verifyWindowsSigningConfig();
    process.stdout.write('Windows code-signing configuration is present.\n');
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Windows code signing is not configured.'}\n`);
    process.exitCode = 1;
  }
}
