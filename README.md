# google-places-api-integration-base44

Arquivos de trabalho do site **andreadv.com** (André Oliveira Advogado), feito no Base44.

O código do site fica no próprio Base44 e não está neste repositório. Aqui ficam os materiais produzidos em volta dele.

## Conteúdo

| Pasta | O que tem |
|---|---|
| `favicon-andre-advogado/final-ramo-sem-fundo/` | Ícone escolhido (ramo de oliveira, sem fundo) em todos os tamanhos: SVG, ICO, PNG 16 a 512, apple-touch-icon, ícones Android e o prompt usado no Base44 |
| `favicon-andre-advogado/ramo/`, `simbolos/`, `opcoes/`, `antigos/` | Alternativas consideradas e descartadas, guardadas como histórico |
| `conteudo/` | Textos aprovados das páginas de conteúdo, já publicados no site: `rascunho-plano-de-saude-negou-cirurgia.md` em `/areas-juridicas/direito-medico-e-da-saude/plano-de-saude-negou-cirurgia`, `rascunho-reajuste-abusivo-plano-de-saude.md` em `/areas-juridicas/direito-medico-e-da-saude/reajuste-abusivo-plano-de-saude`, `rascunho-plano-cancelado-por-atraso.md` em `/areas-juridicas/direito-medico-e-da-saude/plano-de-saude-cancelado-por-atraso`, `rascunho-inss-negou-beneficio.md` em `/areas-juridicas/direito-previdenciario/inss-negou-beneficio`, `rascunho-verbas-rescisorias-demissao.md` em `/areas-juridicas/direito-do-trabalho/verbas-rescisorias-demissao`, `rascunho-faculdade-reter-diploma.md` em `/areas-juridicas/direito-estudantil/faculdade-reter-diploma-divida` e `rascunho-isencao-ir-doenca-grave.md` em `/areas-juridicas/direito-tributario/isencao-ir-doenca-grave` |
| `perfil-google/` | Checklist para completar o Perfil da Empresa no Google, com descrição sugerida, regras do Google e da OAB e ideias de atualizações |
| `acompanhamento/` | Registro das visitas ao site e dos contatos recebidos (dados do Analytics do Base44), medição a medição |

## Resumo do que foi feito no site

- **Avaliações do Google:** a integração usa a Places API (New) com a chave guardada nos Secrets do Base44 (`GOOGLE_PLACES_API_KEY`, `GOOGLE_PLACE_ID`). Como não há faturamento ativo, a API só entrega a nota e o total de avaliações. Os textos das avaliações são cadastrados manualmente no painel /admin.
- **Identidade:** o site se chama "André Oliveira Advogado" nos títulos, nos dados para o Google, no manifest e no nome do app no Base44.
- **SEO técnico:** descrições próprias por página, sitemap e llms.txt gerados pelo app (`src/routes/sitemap[.]xml.js` e `src/routes/llms[.]txt.js` no Base44), noindex nas páginas de login e no painel, redirecionamento 301 de oliveiradireito.com para andreadv.com.
- **Search Console:** a propriedade https://andreadv.com/ está verificada pelo Base44 e o sitemap foi enviado.
- **Google Analytics 4 (G-7TLC98576V):** só é carregado depois que o visitante clica em "Aceitar" no aviso de cookies (`src/lib/consentimento.js` e `src/components/site/AvisoCookies.jsx` no Base44). Os sinais de publicidade ficam desligados, a página /admin fica de fora, os cliques no WhatsApp e no e-mail também são enviados ao Analytics, e o item 8 da Política de Privacidade explica tudo isso. O contêiner do Tag Manager (GTM-WZ8XSX86) não é usado. O ID de medição é público por natureza e não é uma credencial.
- **Biblioteca (`/biblioteca`):** página com leis, normas do CFM e da ANS e livros de acesso aberto, com destaque para Direito Médico e da Saúde, busca por tema ou número e filtros por categoria (Constituição e leis, Exercício da Medicina, Normas do CFM, Planos de saúde, Livros, Outras áreas). Os documentos aparecem numa estante, cada um com uma capa desenhada em CSS (ilustrativa, com cor por coleção), a descrição e a forma de acesso: "Baixar PDF", "Abrir página (com PDF)" ou "Ler online", conforme o formato. Só traz links para as fontes oficiais, sem copiar arquivos. A lista fica em `src/lib/biblioteca.js` e a página em `src/routes/_site/biblioteca.jsx`, no Base44. "Biblioteca" ocupa no menu o lugar de "Envio de Informações". O formulário continua em `/envio-de-informacoes`, com links nas áreas, nos guias, na página inicial, no Escritório e na Biblioteca.
- **Menu:** Início · Escritório · Áreas de Atuação · Biblioteca · Avaliações · Contato (lista `NAV_ITEMS` em `src/lib/site.js`; o rodapé repete o menu). Os endereços continuam os mesmos (`/escritorio`, `/areas-juridicas`, …).
- **Fim de ano (temporário):** faixa de Natal (até 27/12/2026) e de Ano-Novo (de 28/12/2026 a 06/01/2027), com animação curta que toca uma vez por visita. No Natal, o Papai Noel passa de trenó com neve. No Ano-Novo, "2026" aparece no centro, um homem de terno traz um "7" para o lugar do 6, surge "Feliz 2027", que encolhe e vira a faixa do topo. O código fica em `src/components/site/FestasFimDeAno.jsx` no Base44. A partir de 07/01/2027 o componente não mostra nada, e o site fica como antes.

Nenhuma chave, senha ou credencial é guardada neste repositório.
