/** Puts the models into a folder while the server's image is built, so that the studio never has to wait for them:  node src/server/fetch-models.ts /models */
import { ensureModel, LETTERS, LISTENER, QUICK, SPLITTER, WRITER } from './services/models.ts';

const into = process.argv[2]; if (!into) throw new Error('Say which folder the models go into.');
for (const m of [SPLITTER, QUICK, LISTENER, LETTERS, WRITER]) console.log(await ensureModel(m, 5, into));
