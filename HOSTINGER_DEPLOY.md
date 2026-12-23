# Guia de Publicação — EskimóFood (GitHub → Hostinger)

Este projeto já está preparado para ser conectado ao **GitHub** e publicado na **Hostinger**.

---

## 1. Enviar o projeto para o GitHub

Use o botão **GitHub** exibido no chat para conectar ou sincronizar este repositório com sua conta do GitHub.

> Arquivos sensíveis e pastas locais (`node_modules/`, `dist/`, `.env*`, `whatsapp-auth/`) já estão protegidos no `.gitignore` e não serão enviados para o repositório.

---

## 2. Publicar na Hostinger pelo GitHub

Escolha a opção correspondente ao seu plano na Hostinger:

### Opção A: Hostinger Node.js Web App / Cloud / VPS (Completa)
Mantém o servidor Express + APIs + conexão WhatsApp por QR Code funcionando.

- **Repositório GitHub:** selecione seu repositório e a branch (`main`)
- **Versão do Node.js:** `22` (já definida em `package.json`)
- **Comando de Build:** `npm run build`
- **Comando de Inicialização (Start):** `npm start`
- **Porta:** automática via `process.env.PORT` (padrão `3000`)
- **Variável de ambiente opcional:** `EXTRA_ADMIN_EMAILS` (para adicionar outros e-mails Google além de `leandguitar22@gmail.com`)

### Opção B: Hospedagem Compartilhada / Site Estático (Vite)
Ideal se você estiver usando hospedagem web padrão sem Node.js ativo.

- **Framework / Preset:** `Vite` ou `React`
- **Comando de Build:** `npm run build`
- **Pasta de saída (Output directory):** `dist`
- O arquivo `public/.htaccess` é copiado automaticamente para `dist/.htaccess` para garantir que todas as rotas funcionem sem erro 404.
- **Observação:** o cardápio, mapa de raios, CEP, Firebase e envio do pedido pelo link direto `wa.me` no WhatsApp funcionam 100% no navegador. Apenas o pareamento de WhatsApp por QR Code no servidor depende da **Opção A (Node.js)**.

---

## 3. Passo único no Firebase (Login do Gerente em qualquer domínio e computador)

O painel `#gerente` usa autenticação **somente por E-mail e Senha**, por isso funciona em **qualquer domínio da Hostinger e em qualquer computador**, sem erro de domínio não autorizado (`auth/unauthorized-domain`):

1. Abra o [Firebase Console](https://console.firebase.google.com/) no projeto **`gen-lang-client-0090326045`**.
2. Vá em **Authentication** → **Sign-in method**.
3. Clique em **Add new provider** (ou edite **E-mail/senha / Email/Password**) e marque **Ativar** (não é necessário ativar link sem senha).
4. Ao abrir `#gerente` no site, clique em **Definir Senha** (se o e-mail `leandguitar22@gmail.com` já foi usado antes) ou **1º Acesso** para criar sua senha e confirmar o e-mail uma única vez.

