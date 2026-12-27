<template>
  <div class="chat-patch-frame">
    <iframe ref="frameRef" :src="frameSrc" class="chat-patch-iframe" allow="clipboard-read; clipboard-write; microphone" />
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { send, useContext } from '@koishijs/client'
import { isRecord, requestConsole } from './bridge'
import type { SatoriGatewayPayload } from '../../src/types'

const frameRef = ref<HTMLIFrameElement | null>(null)
const frameSrc = ref('')
const ctx = useContext()
let disposeBackendEvent: (() => void) | undefined

function post(payload: Record<string, unknown>) {
  frameRef.value?.contentWindow?.postMessage(payload, window.location.origin)
}

async function handleMessage(event: MessageEvent<unknown>) {
  if (event.origin !== window.location.origin || event.source !== frameRef.value?.contentWindow) return
  const data = event.data
  if (!isRecord(data)) return
  if (data.source === 'chat-patch-ready') {
    try {
      const payload = await send('chat-patch/bootstrap')
      if (!payload || !frameRef.value) throw new Error('控制台尚未连接')
      frameSrc.value = (payload.basePath || '/chat-patch') + '/web/'
      post({ source: 'chat-patch-bootstrap', payload })
    } catch (error) {
      post({ source: 'chat-patch-bootstrap-error', error: String(error) })
    }
    return
  }
  if (data.source !== 'chat-patch-request' || typeof data.method !== 'string') return
  if (typeof data.id !== 'string' && typeof data.id !== 'number') return

  const id = String(data.id)
  try {
    const payload = await requestConsole(data.method, isRecord(data.params) ? data.params : {})
    post({ source: 'chat-patch-response', id, ok: true, payload })
  } catch (error) {
    post({ source: 'chat-patch-response', id, ok: false, error: String(error) })
  }
}

onMounted(() => {
  window.addEventListener('message', handleMessage)
  disposeBackendEvent = ctx.on('chat-patch/event', (payload: SatoriGatewayPayload) => {
    post({ source: 'chat-patch-event', payload })
  })
  // 开发与生产都走 Koishi 服务端；开发时该路由由 Koishi 自己的 Vite 转换源码
  frameSrc.value = '/chat-patch/web/'
})

onUnmounted(() => {
  disposeBackendEvent?.()
  disposeBackendEvent = undefined
  window.removeEventListener('message', handleMessage)
})
</script>

<style scoped>
.chat-patch-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #f7f9fa;
}

.chat-patch-iframe {
  width: 100%;
  height: 100%;
  border: none;
}
</style>
