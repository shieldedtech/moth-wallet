#!/usr/bin/env node
// First, so the hook is in place before anything loads midnight-js.
import './fetch-hook.js';
import { execute } from '@oclif/core';

await execute({ dir: import.meta.url });
