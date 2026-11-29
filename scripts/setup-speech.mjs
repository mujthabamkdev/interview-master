import {mkdir,writeFile,rename,unlink} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';import {Readable} from 'node:stream';import {pipeline} from 'node:stream/promises';
const directory=new URL('../.data/models/',import.meta.url);await mkdir(directory,{recursive:true,mode:0o700});
const target=new URL('ggml-tiny.en.bin',directory),temporary=new URL('ggml-tiny.en.bin.download',directory);
console.log('Downloading the 75 MB English tiny model from the whisper.cpp model repository. Audio transcription will run locally.');
try{const response=await fetch('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin');if(!response.ok||!response.body)throw new Error(`Model download failed (${response.status}).`);await pipeline(Readable.fromWeb(response.body),createWriteStream(temporary,{mode:0o600}));await rename(temporary,target);console.log('Local speech model installed. Start/restart the companion and unlock Connections.');}catch(error){await unlink(temporary).catch(()=>{});console.error(error.message);process.exitCode=1;}
