import {
  Database, File, FileArchive, FileAudio, FileCode, FileImage, FileJson,
  FileSpreadsheet, FileText, FileVideo, Settings2, Terminal,
} from '@lucide/svelte';

const fileTypes = [
  { icon: FileCode, extensions: 'c cc cpp cs css go h hpp htm html java js jsx kt lua php py rb rs scss shader svelte swift ts tsx vue' },
  { icon: FileJson, extensions: 'json jsonc jsonl' },
  { icon: Settings2, extensions: 'conf env ini lock properties toml yaml yml' },
  { icon: FileText, extensions: 'md mdx pdf rst txt' },
  { icon: FileImage, extensions: 'avif bmp gif ico jpeg jpg png svg tif tiff webp' },
  { icon: FileAudio, extensions: 'aac flac m4a mp3 ogg wav' },
  { icon: FileVideo, extensions: 'avi mkv mov mp4 webm' },
  { icon: FileArchive, extensions: '7z bz2 gz rar tar xz zip' },
  { icon: FileSpreadsheet, extensions: 'csv ods tsv xls xlsx' },
  { icon: Database, extensions: 'db sql sqlite sqlite3' },
  { icon: Terminal, extensions: 'bat cmd fish ps1 sh zsh' },
].flatMap(({ icon, extensions }) => extensions.split(' ').map((extension) => [extension, icon] as const));

const iconsByExtension = new Map(fileTypes);

export function fileIcon(name: string) {
  const normalized = name.toLowerCase();
  if (normalized === 'dockerfile' || normalized === 'makefile') return Terminal;
  const dot = normalized.lastIndexOf('.');
  return dot < 0 ? File : iconsByExtension.get(normalized.slice(dot + 1)) ?? File;
}
