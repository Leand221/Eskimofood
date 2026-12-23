import { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  QrCode,
  RefreshCw,
  Send,
} from 'lucide-react';
import { formatPhoneBR } from '../../lib/delivery';
import type {
  WhatsAppGatewayConfigSummary,
  WhatsAppProviderMode,
  WhatsAppState,
} from '../../types';

interface WhatsAppTabProps {
  waState: WhatsAppState;
  waConfig: WhatsAppGatewayConfigSummary;
  onChangeWaConfig: (updater: (prev: WhatsAppGatewayConfigSummary) => WhatsAppGatewayConfigSummary) => void;
  waApiKeyDraft: string;
  onChangeWaApiKeyDraft: (value: string) => void;
  savingWaConfig: boolean;
  waConfigNotice: string;
  waLoading: boolean;
  waServerOffline: boolean;
  waOfflineReason: string;
  checkingWaHealth: boolean;
  pairingPhone: string;
  onChangePairingPhone: (value: string) => void;
  testPhone: string;
  onChangeTestPhone: (value: string) => void;
  testStatusMsg: string;
  onTestHealth: () => void;
  onSwitchMode: (mode: WhatsAppProviderMode) => void;
  onSaveEvolutionConfig: (e: React.FormEvent) => void;
  onConnect: (fresh?: boolean) => void;
  onRequestPairingCode: (e: React.FormEvent) => void;
  onDisconnect: () => void;
  onSendTest: (e: React.FormEvent) => void;
}

export function WhatsAppTab({
  waState,
  waConfig,
  onChangeWaConfig,
  waApiKeyDraft,
  onChangeWaApiKeyDraft,
  savingWaConfig,
  waConfigNotice,
  waLoading,
  waServerOffline,
  waOfflineReason,
  checkingWaHealth,
  pairingPhone,
  onChangePairingPhone,
  testPhone,
  onChangeTestPhone,
  testStatusMsg,
  onTestHealth,
  onSwitchMode,
  onSaveEvolutionConfig,
  onConnect,
  onRequestPairingCode,
  onDisconnect,
  onSendTest,
}: WhatsAppTabProps) {
  const [showGatewayAdvanced, setShowGatewayAdvanced] = useState(
    waConfig.mode === 'evolution'
  );

  const statusBadge =
    waState.status === 'connected'
      ? { label: 'Conectado', cls: 'bg-green-100 text-green-800 border-green-200' }
      : waState.status === 'qr'
        ? { label: 'QR Pronto', cls: 'bg-yellow-100 text-yellow-900 border-yellow-300' }
        : waState.status === 'connecting'
          ? { label: 'Conectando...', cls: 'bg-blue-100 text-blue-800 border-blue-200' }
          : waState.status === 'error'
            ? { label: 'Atenção', cls: 'bg-red-100 text-red-800 border-red-200' }
            : { label: 'Desconectado', cls: 'bg-neutral-100 text-neutral-700 border-neutral-200' };

  return (
    <section className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-neutral-900">
            API WhatsApp Integrada
          </h1>
          <p className="text-sm text-neutral-500">
            API embutida diretamente no servidor da loja para gerar QR Code e enviar comprovantes de pedidos automaticamente.
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl border self-start ${statusBadge.cls}`}
        >
          <span className="w-2 h-2 rounded-full bg-current" />
          {statusBadge.label}
        </span>
      </div>

      {waServerOffline && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 text-xs text-amber-900 space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <p className="font-bold text-sm">
              Conexão momentaneamente sem resposta no servidor (`/api/whatsapp`)
            </p>
            <button
              type="button"
              disabled={checkingWaHealth}
              onClick={onTestHealth}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-900 hover:bg-amber-800 disabled:opacity-60 text-white text-xs font-bold rounded-lg cursor-pointer self-start"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingWaHealth ? 'animate-spin' : ''}`} />
              {checkingWaHealth ? 'Testando...' : 'Testar Conexão Agora'}
            </button>
          </div>
          {(waOfflineReason || waState.lastError) && (
            <p className="font-medium text-amber-950 bg-amber-100/80 border border-amber-200 rounded-lg px-3 py-2">
              Diagnóstico: {waOfflineReason || waState.lastError}
            </p>
          )}
          <p>
            Tentando reconectar automaticamente a cada 3 segundos. Na Hostinger, confirme o <strong>Arquivo de entrada</strong> como <code>server.js</code> e o <strong>Comando de construção</strong> como <code>npm run build</code>. Enquanto isso, o botão manual <strong>WhatsApp (wa.me)</strong> segue ativo nos pedidos.
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-neutral-200 rounded-2xl p-6 flex flex-col items-center text-center space-y-4">
          {waState.status === 'connected' ? (
            <>
              <div className="w-16 h-16 rounded-full bg-green-100 text-green-700 flex items-center justify-center">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <div>
                <h2 className="font-display text-lg font-bold text-neutral-900">
                  WhatsApp Conectado
                </h2>
                <p className="text-sm text-neutral-600 mt-1 tabular-nums">
                  {waState.pushName || 'EskimóFood'}
                  {waState.phoneNumber ? ` · +${waState.phoneNumber}` : ''}
                </p>
                {waState.detail && (
                  <p className="text-xs text-green-700 mt-1">{waState.detail}</p>
                )}
              </div>
              <button
                type="button"
                disabled={waLoading}
                onClick={onDisconnect}
                className="px-4 py-2 bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-bold rounded-lg cursor-pointer"
              >
                Desconectar Aparelho
              </button>
            </>
          ) : waState.status === 'qr' && waState.qrDataUrl ? (
            <>
              <img
                src={waState.qrDataUrl}
                alt="QR Code de conexão WhatsApp EskimóFood"
                className="w-64 h-64 border border-neutral-200 rounded-xl p-2 bg-white"
              />
              <div className="space-y-1">
                <p className="font-display font-bold text-sm text-neutral-900">
                  Escaneie com o WhatsApp da loja
                </p>
                <p className="text-xs text-neutral-600">
                  WhatsApp &rarr; Aparelhos conectados &rarr; Conectar aparelho
                </p>
              </div>
              <button
                type="button"
                disabled={waLoading}
                onClick={() => onConnect(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold border border-neutral-300 rounded-lg hover:bg-neutral-50 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Atualizar QR Code
              </button>
            </>
          ) : (
            <>
              <div className="w-16 h-16 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center">
                <QrCode className="w-8 h-8" />
              </div>
              <div>
                <h2 className="font-display text-lg font-bold text-neutral-900">
                  {waState.status === 'connecting'
                    ? 'Conectando ao WhatsApp...'
                    : 'Conectar WhatsApp da Loja'}
                </h2>
                <p className="text-xs text-neutral-600 mt-1 max-w-sm">
                  {waState.lastError ||
                    waState.detail ||
                    (waConfig.mode === 'evolution'
                      ? 'Salve os dados do gateway externo abaixo e clique para gerar o QR Code.'
                      : 'Clique abaixo para gerar o QR Code direto deste servidor sem depender de serviços externos.')}
                </p>
              </div>
              <button
                type="button"
                disabled={waLoading || waState.status === 'connecting'}
                onClick={() => onConnect(true)}
                className="px-5 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-sm font-bold rounded-xl transition-colors cursor-pointer"
              >
                {waState.status === 'connecting'
                  ? 'Gerando QR Code...'
                  : 'Gerar QR Code WhatsApp'}
              </button>

              {waConfig.mode === 'baileys' && (
                <form
                  onSubmit={onRequestPairingCode}
                  className="w-full pt-4 mt-2 border-t border-neutral-100 space-y-2.5 text-left"
                >
                  <p className="text-xs font-semibold text-neutral-700">
                    Ou conectar pelo número (código de 8 dígitos):
                  </p>
                  <div className="flex gap-2">
                    <input
                      type="tel"
                      required
                      value={pairingPhone}
                      onChange={(e) => onChangePairingPhone(formatPhoneBR(e.target.value))}
                      placeholder="(11) 99999-8888"
                      className="flex-1 px-3 py-2 text-xs border border-neutral-300 rounded-lg tabular-nums"
                    />
                    <button
                      type="submit"
                      disabled={waLoading}
                      className="px-3.5 py-2 bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      Gerar Código
                    </button>
                  </div>
                  {waState.pairingCode && (
                    <div className="p-3 bg-yellow-50 border border-yellow-300 rounded-xl text-center">
                      <p className="text-[11px] text-neutral-700">
                        Digite este código no WhatsApp &rarr; Aparelhos conectados &rarr; Conectar com número:
                      </p>
                      <p className="font-mono text-xl font-extrabold tracking-widest text-red-600 mt-1">
                        {waState.pairingCode}
                      </p>
                    </div>
                  )}
                </form>
              )}
            </>
          )}
        </div>

        <div className="space-y-6">
          <div className="bg-white border border-neutral-200 rounded-2xl p-6 space-y-5">
            <div>
              <h2 className="font-display text-base font-bold text-neutral-900">
                Testar Envio de Mensagem
              </h2>
              <p className="text-xs text-neutral-500 mt-1">
                Após conectar o WhatsApp ao lado, envie uma mensagem de teste para confirmar que o disparo está ativo.
              </p>
            </div>

            <form onSubmit={onSendTest} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">
                  Número de WhatsApp para teste
                </label>
                <input
                  type="tel"
                  required
                  value={testPhone}
                  onChange={(e) => onChangeTestPhone(formatPhoneBR(e.target.value))}
                  placeholder="(11) 99999-8888"
                  className="w-full px-3 py-2.5 text-sm border border-neutral-300 rounded-lg tabular-nums"
                />
              </div>
              <button
                type="submit"
                disabled={waState.status !== 'connected'}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold rounded-lg cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                Enviar Mensagem de Teste
              </button>
              {testStatusMsg && (
                <p className="text-xs font-medium text-neutral-700">{testStatusMsg}</p>
              )}
            </form>

            <div className="p-4 bg-neutral-50 border border-neutral-200 rounded-xl text-xs text-neutral-600 space-y-1.5">
              <p className="font-semibold text-neutral-900">Como funciona nos pedidos:</p>
              <p>
                • Ao clicar em <strong>Aceitar Pedido</strong>, o sistema dispara o comprovante completo direto pelo servidor para o cliente.
              </p>
              <p>
                • Ao clicar em <strong>Saiu para Entrega</strong> ou <strong>Entregue</strong>, o cliente recebe atualização automática.
              </p>
              <p>
                • Se o WhatsApp estiver desconectado, o botão manual via <strong>wa.me</strong> continua disponível como backup imediato.
              </p>
            </div>
          </div>

          <div className="bg-white border border-neutral-200 rounded-2xl overflow-hidden">
            <button
              type="button"
              onClick={() => setShowGatewayAdvanced((v) => !v)}
              className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-neutral-50 cursor-pointer"
            >
              <div>
                <p className="text-xs font-bold text-neutral-900">
                  Avançado: Gateway Externo (Evolution API)
                </p>
                <p className="text-[11px] text-neutral-500">
                  {waConfig.mode === 'evolution'
                    ? 'Ativo — usando URL externa em vez do motor embutido'
                    : 'Opcional — só use se a hospedagem bloquear conexão direta (erro 405)'}
                </p>
              </div>
              {showGatewayAdvanced ? (
                <ChevronUp className="w-4 h-4 text-neutral-500" />
              ) : (
                <ChevronDown className="w-4 h-4 text-neutral-500" />
              )}
            </button>

            {showGatewayAdvanced && (
              <div className="px-5 pb-5 pt-2 border-t border-neutral-100 space-y-4">
                <div className="inline-flex bg-neutral-100 p-1 rounded-xl border border-neutral-200">
                  <button
                    type="button"
                    disabled={savingWaConfig}
                    onClick={() => onSwitchMode('baileys')}
                    className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                      waConfig.mode === 'baileys'
                        ? 'bg-white text-neutral-900 shadow-xs'
                        : 'text-neutral-600 hover:text-neutral-900'
                    }`}
                  >
                    Motor Embutido (Padrão)
                  </button>
                  <button
                    type="button"
                    disabled={savingWaConfig}
                    onClick={() => onSwitchMode('evolution')}
                    className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                      waConfig.mode === 'evolution'
                        ? 'bg-white text-neutral-900 shadow-xs'
                        : 'text-neutral-600 hover:text-neutral-900'
                    }`}
                  >
                    Evolution API Externa
                  </button>
                </div>

                {waConfig.mode === 'evolution' && (
                  <form onSubmit={onSaveEvolutionConfig} className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 mb-1">
                        URL da API (https://...)
                      </label>
                      <input
                        type="url"
                        required
                        value={waConfig.apiUrl}
                        onChange={(e) =>
                          onChangeWaConfig((prev) => ({ ...prev, apiUrl: e.target.value }))
                        }
                        placeholder="https://sua-evolution-api.com"
                        className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-neutral-700 mb-1">
                          Nome da Instância
                        </label>
                        <input
                          type="text"
                          required
                          value={waConfig.instanceName}
                          onChange={(e) =>
                            onChangeWaConfig((prev) => ({
                              ...prev,
                              instanceName: e.target.value,
                            }))
                          }
                          placeholder="eskimofood"
                          className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-neutral-700 mb-1">
                          API Key {waConfig.hasApiKey ? `(${waConfig.apiKeyPreview})` : '*'}
                        </label>
                        <input
                          type="password"
                          required={!waConfig.hasApiKey}
                          value={waApiKeyDraft}
                          onChange={(e) => onChangeWaApiKeyDraft(e.target.value)}
                          placeholder={
                            waConfig.hasApiKey ? 'Manter atual' : 'Cole sua apikey'
                          }
                          className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg"
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="submit"
                        disabled={savingWaConfig}
                        className="px-4 py-2 bg-neutral-900 hover:bg-neutral-800 disabled:opacity-60 text-white text-xs font-bold rounded-lg cursor-pointer"
                      >
                        {savingWaConfig ? 'Salvando...' : 'Salvar Gateway Externo'}
                      </button>
                      {waConfigNotice && (
                        <p className="text-xs font-medium text-neutral-700">{waConfigNotice}</p>
                      )}
                    </div>
                  </form>
                )}

                {waConfig.mode === 'baileys' && waConfigNotice && (
                  <p className="text-xs font-medium text-neutral-700">{waConfigNotice}</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
