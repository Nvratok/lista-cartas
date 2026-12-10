# Caça às cartas

Lista colaborativa de cartas de Magic para o evento. Cada pessoa se cadastra com usuário e senha, escolhe a impressão exata (coleção, número, foil) com a imagem do Scryfall, e quem achar a carta de alguém avisa pela lista.

Site estático (GitHub Pages) com banco no Supabase, no mesmo esquema do organizador de torneios.

## Arquivos

- `supabase.sql`: tabelas, regras e funções. Rodar uma vez no SQL Editor do Supabase (pode rodar de novo sem problema).
- `config.js`: endereço e chave pública do Supabase, nome e descrição do evento.
- `app.js`: interface. Busca de cartas e imagens direto no Scryfall.
- `style.css`, `index.html`, `assets/`, `vendor/supabase.js` (supabase-js 2.119.2, UMD).

## Colocar no ar

1. **Banco**: no Supabase, abra *SQL Editor*, cole o `supabase.sql` inteiro e clique em *Run*. O projeto é o `qtkknazvnkqmjcvfmewc`, separado do organizador de torneios (o `config.js` já aponta para ele). Não precisa mexer em nenhuma configuração de Auth.
2. **Site**: crie um repositório novo no GitHub (ex.: `lista-cartas`), envie todos os arquivos desta pasta, e em *Settings › Pages* escolha *Deploy from a branch*, branch `main`, pasta `/ (root)`.
3. Em um ou dois minutos o site fica em `https://nvratok.github.io/lista-cartas/`. Mande esse link no grupo.

## Como funciona

- **Cadastro**: usuário (3 a 20 letras minúsculas, números, `.` ou `_`), apelido e senha. Sem e-mail. A primeira conta criada vira organizadora.
- **Esqueceu a senha**: o organizador troca em *Conta › Trocar a senha de alguém*.
- **Adicionar carta**: digite o nome (inglês, ou português apertando Enter), cole o link do Scryfall ou digite coleção e número (`m10 146`). Escolha a impressão exata ou **Qualquer impressão**, o acabamento, a quantidade e uma observação.
- **Colar lista**: aceita a lista do LigaMagic (`4 Contramágica`, `1 Nome [SIGLA]`, sideboard depois de uma linha em branco) e também Moxfield/Arena (`4 Nome (SET) 123 *F*`). Nomes em português ou inglês. Linhas com sigla procuram aquela edição; as sem sigla entram como qualquer impressão. Antes de importar dá para conferir, tirar linhas e alternar entre edição exata e qualquer edição. Até 200 linhas por vez.
- **Qualquer impressão**: a carta aparece com uma imagem só para ilustrar e a etiqueta "Qualquer edição". Dá para mudar depois em *Editar*.
- Carta repetida que ainda está sendo procurada soma na quantidade em vez de virar outra linha.
- **Editar várias**: marque as suas cartas e aplique de uma vez: consegui, voltar a procurar, qualquer edição ou edição exata, normal ou foil, observação, excluir. Cada um só mexe nas próprias cartas.
- **Visualização**: em cartas ou em lista; listas de cada pessoa abrem e fecham (o site lembra a escolha em cada aparelho).
- **Achei!**: qualquer pessoa logada marca a carta de outra como achada, dizendo onde e por quanto. O dono confirma com *Consegui* ou volta com *Não era essa*.
- **Texto para o WhatsApp**: monta a lista do que falta, por pessoa, com o link, para colar no grupo.
- A lista é aberta para leitura (quem tem o link vê); só quem tem cadastro adiciona ou marca. Ninguém lê senhas: elas ficam com bcrypt, e todas as alterações passam por funções que conferem a sessão. Oito senhas erradas seguidas travam a conta por 10 minutos.
- A lista atualiza sozinha quando alguém mexe (tempo real do Supabase).

Imagens e dados das cartas: [Scryfall](https://scryfall.com). Magic: The Gathering é marca da Wizards of the Coast; este site não é afiliado.
