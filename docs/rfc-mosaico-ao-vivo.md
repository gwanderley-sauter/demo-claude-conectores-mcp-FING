# RFC — Mosaico ao Vivo: demo de Conectores e MCP no FING

Nov 27, 2026 · @Gustavo Wanderley · Status: Rascunho

## Resumo

Propomos uma demo ao vivo em que a plateia do FING desenha pelo celular e o Claude transforma os desenhos em um mosaico no Canva. Cada participante lê um QR Code, informa seu @, desenha em uma tela em branco e envia; o desenho é salvo como SVG em um bucket GCS. O Claude lê os desenhos por um servidor MCP próprio e monta o mosaico com o conector oficial do Canva.

A demo prova, em poucos minutos e com a participação da plateia, os dois caminhos de integração do Claude: um sistema interno exposto via MCP e um conector pronto de mercado, trabalhando juntos na mesma conversa.

## Contexto e motivação

A palestra no FING, em Garanhuns, trata de conectores e MCP no Claude. Luís monta os slides; Wanderley arquiteta e opera a demo, com apoio do Claude no desenho da solução.

Explicar MCP só com slides é abstrato. Uma demo em que o público produz os dados torna o conceito concreto: cada pessoa vê o próprio desenho atravessar o pipeline e aparecer no telão.

A solução roda no Cloud Run da Sauter e é deployável por pipeline, para que a demo também sirva de referência técnica reutilizável depois do evento.

## Objetivos e não-objetivos

**Objetivos**

- Permitir que qualquer participante desenhe e envie um desenho pelo celular em menos de 3 minutos, sem instalar nada.
- Armazenar cada desenho como SVG (e PNG derivado) em bucket GCS, identificado pelo @ do participante.
- Expor os desenhos ao Claude por um servidor MCP próprio, conectado como conector customizado.
- Gerar o mosaico final com o conector do Canva, ao vivo, na mesma conversa.
- Ter deploy reproduzível (Terraform + pipeline) no projeto GCP da Sauter.

**Não-objetivos**

- Autenticação de usuários: o @ é autodeclarado, sem login.
- Persistência de longo prazo: os desenhos são apagados após o evento.
- Escala acima de algumas centenas de participantes simultâneos.
- Edição colaborativa ou visualização em tempo real dos desenhos dos outros.

## Arquitetura proposta

O fluxo tem duas metades: a plateia alimenta o bucket, e o Claude consome o bucket via MCP para entregar o mosaico ao Canva.

&#91;embedded content: arquitetura da demo · 8 componentes, 2 metades\]

O Claude, em destaque, é o único ponto que fala com o MCP próprio e com o conector do Canva na mesma conversa.

## Detalhamento dos componentes

### App de desenho (Cloud Run)

Web app mobile-first com três telas: informar o @, desenhar, enviar. O canvas usa **Fabric.js**, que já oferece pincéis (lápis, spray, padrões, borracha), cores, espessura e desfazer, e exporta SVG nativamente com `toSVG()`.

- Canvas com `touch-action: none` e zoom/scroll bloqueados, para o dedo desenhar em vez de rolar a página.
- Timer visível de 2–3 minutos e botão de envio único.
- Aviso na primeira tela: o desenho e o @ aparecerão no telão.

### API de upload

Recebe o SVG via POST e executa, em ordem:

1. Valida o tamanho (limite de 1–2 MB).
2. Sanitiza o SVG no servidor (DOMPurify ou equivalente), removendo `<script>`, handlers de eventos e referências externas.
3. Normaliza o @: minúsculas, sem o `@`, apenas `[a-z0-9._]`.
4. Renderiza um PNG derivado (resvg ou sharp).
5. Grava os dois arquivos no bucket, com o @ original como metadata do objeto.

### Bucket GCS

Bucket privado, sem acesso público, com objetos em `desenhos/<handle>_<timestamp>.svg` e `.png`. Uma regra de ciclo de vida apaga tudo alguns dias após o evento.

### Servidor MCP (Cloud Run)

Servidor MCP remoto, adicionado ao Claude como conector customizado. Ferramentas propostas:

| Ferramenta | Entrada | Saída |
| --- | --- | --- |
| `list_drawings` | filtro de data opcional | lista de @, nome do objeto, data de envio |
| `get_drawing` | nome do objeto | PNG para o Claude visualizar + signed URL do SVG e do PNG |
| `exclude_drawing` | nome do objeto, motivo | marca o desenho como excluído do mosaico |

O PNG permite que o Claude *veja* o desenho e faça moderação; o SVG, para o Claude, é apenas texto de paths. As signed URLs (validade de 1 hora) dão ao Canva acesso temporário às imagens sem abrir o bucket.

### Conector do Canva

O Claude usa o conector oficial do Canva para criar o design do mosaico: grade com os desenhos aprovados, @ sob cada um, título e identidade do FING. A capacidade exata do conector de importar dezenas de imagens e posicioná-las em grade ainda precisa ser validada (ver Riscos).

## Segurança, privacidade e moderação

- **SVG como vetor de ataque:** SVG pode carregar scripts e links externos. Todo arquivo é sanitizado no backend antes de gravar, e o Canva recebe preferencialmente o PNG derivado.
- **Bucket privado:** nenhum objeto é público; acesso externo só por signed URL de curta duração, emitida pelo servidor MCP.
- **Servidor MCP:** protegido por token ou OAuth; a conta de serviço tem apenas leitura no bucket, mais a permissão de marcar exclusões.
- **Abuso na API:** rate limit por IP e limite de tamanho por requisição.
- **Privacidade:** a primeira tela avisa que desenho e @ irão ao telão, e o @ é opcional. Os arquivos são apagados por regra de ciclo de vida após o evento, em linha com a LGPD.
- **Moderação:** antes de montar o mosaico, o Claude visualiza os PNGs e exclui desenhos impróprios. O tema conversa diretamente com a palestra de segurança e IA responsável.

## Riscos e mitigações

O maior risco é o conector do Canva não montar o mosaico como planejado; ele deve ser validado antes de qualquer outra entrega.

| Risco | Impacto | Probabilidade | Mitigação |
| --- | --- | --- | --- |
| Conector do Canva não importa dezenas de imagens por URL nem posiciona em grade | Alto | Média | Spike com 10 imagens antes de tudo. Plano B: o Claude monta o mosaico como artifact (SVG/HTML) e o Canva entra só na arte final (capa, título, moldura) |
| Wi-Fi do local instável ou saturado | Alto | Média | Testar a rede antes; app leve; orientar uso de 4G; limitar o payload |
| Demo ao vivo falha no palco | Alto | Baixa | Bucket pré-populado com \~20 desenhos de colegas; vídeo gravado do fluxo completo como backup |
| Desenhos impróprios no telão | Médio | Alta | Moderação visual pelo Claude via PNG antes do mosaico; revisão rápida do apresentador |
| Exposição do @ sem consentimento claro | Médio | Baixa | Aviso na primeira tela; @ opcional; exclusão automática após o evento |
| SVG malicioso (script embutido) | Médio | Baixa | Sanitização no backend; limite de tamanho; Canva recebe PNG |
| Colisão ou caracteres inválidos no @ | Baixo | Alta | Normalização + timestamp no nome do objeto; @ original em metadata |
| Cold start com dezenas de acessos simultâneos ao QR | Médio | Média | `min-instances=1` durante o evento; região `southamerica-east1`; teste de carga leve |
| Scroll e zoom do navegador atrapalham o desenho no celular | Médio | Alta | `touch-action: none`, viewport travado, teste em iOS e Android |

## Roteiro da demo ao vivo

1. Luís apresenta conectores e MCP; o QR Code aparece no slide.
2. A plateia desenha com timer de 2–3 minutos; um contador ao vivo mostra os desenhos recebidos.
3. No Claude: “Liste os desenhos do FING”. A plateia vê o MCP próprio sendo chamado.
4. “Descarte os impróprios e monte um mosaico no Canva com o @ de cada um.” Aparecem a moderação visual e o conector do Canva.
5. O mosaico vai para o telão; fechamento com QR Code para o resultado final.

## Plano de execução

As entregas seguem em ordem de dependência; a data do evento ainda define os prazos.

- [x] Decisão entre plano A e B: **plano B** (27/11/2026). Falta validar o upload por signed URL no Canva
- [ ] App de desenho com Fabric.js, testado em iOS e Android
- [ ] API de upload com sanitização, normalização do @ e geração de PNG
- [ ] Bucket GCS com ciclo de vida e Terraform do ambiente
- [ ] Pipeline de deploy para o Cloud Run da Sauter
- [ ] Servidor MCP com `list_drawings`, `get_drawing` e `exclude_drawing`, conectado ao Claude
- [ ] Pré-popular o bucket com \~20 desenhos e gravar o vídeo de backup
- [ ] Ensaio completo com celulares reais e rede do local

## Questões em aberto

- Qual a data e a duração do slot da palestra, e quanto tempo cabe à demo?
- Qual o público esperado (número de participantes)?
- ~~O projeto GCP e o domínio da Sauter estão liberados para o deploy?~~ Projeto: `sauter-poc-genai` (27/11/2026). O domínio continua em aberto; o QR pode usar a URL `run.app`.
- O “um desenho por pessoa” é regra, com reenvio sobrescrevendo o anterior?
- ~~O @ é de qual rede (Instagram, LinkedIn) ou livre?~~ Livre: digitado na hora, sem conexão com nenhuma rede (27/11/2026).
- Qual conta do Canva será usada, e o plano dela permite o volume de imagens?
