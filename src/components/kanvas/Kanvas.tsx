import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import editor from './kanvas.html?raw';

// XMihura/Kanvas v0.5.0. The local editor adds the List view and work queues.
const bridge = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:">
<script>
let serial=0;
window.fetch=(url,opts={})=>{
 if(url!=='api/board')return Promise.resolve(new Response(null,{status:404}));
 const id=++serial;
 const h=new Headers(opts.headers);
 return new Promise((resolve,reject)=>{
 const timer=setTimeout(()=>{removeEventListener('message',receive);reject(Error('Board timeout'))},15000);
 function receive(e){
 if(e.source!==parent||e.data?.id!==id)return;
 clearTimeout(timer);
 removeEventListener('message',receive);
 const [status,text,etag]=e.data.result;
 resolve(new Response(status===304?null:text,{status,headers:{ETag:etag}}));
 }
 addEventListener('message',receive);
 parent.postMessage({id,kanvas:true,body:opts.method==='PUT'?opts.body:null,expected:h.get('If-Match')||h.get('If-None-Match')},'*');
 });
};
</script>`;
const page = editor
  .replace('<head>', '<head>' + bridge)
  .replace('else if (location.protocol.startsWith("http"))', 'else')
  .replace('location.pathname + location.search;', '"#";');

export function Kanvas({ projectPath }: { projectPath: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    async function route(
      e: MessageEvent<{
        kanvas?: boolean;
        id: number;
        body: string | null;
        expected: string | null;
      }>
    ) {
      const source = frame.current?.contentWindow;
      if (!source || source !== e.source || !e.data?.kanvas) return;
      const { id, body, expected } = e.data;
      try {
        const result = await invoke('kanvas_board', { projectPath, body, expected });
        setError('');
        source.postMessage({ id, result }, '*');
      } catch (err) {
        setError(String(err));
        source.postMessage({ id, result: [500, JSON.stringify({ error: String(err) }), ''] }, '*');
      }
    }
    function receive(e: MessageEvent<Parameters<typeof route>[0]['data']>) {
      void route(e);
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [projectPath]);
  return (
    <>
      <button
        data-tour="kanvas"
        type="button"
        style={{ color: 'inherit', cursor: 'pointer', background: 'transparent', border: 0 }}
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        Kanvas
      </button>
      <dialog
        ref={dialog}
        aria-label="Kanvas"
        style={{
          width: '95vw',
          height: '92vh',
          padding: 0,
          border: 0,
          borderRadius: 12,
          margin: 'auto',
          background: 'Canvas',
          color: 'CanvasText',
        }}
      >
        <div
          style={{ display: 'flex', alignItems: 'center', padding: '0 16px', height: 42, gap: 16 }}
        >
          <strong>Kanvas</strong>
          <span>{error || 'kanvas.json · Auto-save'}</span>
          <button
            style={{ marginLeft: 'auto', color: 'inherit', cursor: 'pointer' }}
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </div>
        {open && (
          <iframe
            ref={frame}
            sandbox="allow-scripts allow-modals"
            title="Kanvas project board"
            srcDoc={page}
            style={{ border: 0, width: '100%', height: 'calc(100% - 42px)' }}
          />
        )}
      </dialog>
    </>
  );
}
