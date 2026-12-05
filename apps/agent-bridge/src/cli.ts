import process from 'node:process';
import { main } from './main';

declare const __OPENZCAD_APP_VERSION__: string;

process.exitCode = await main(process.argv.slice(2), __OPENZCAD_APP_VERSION__);
