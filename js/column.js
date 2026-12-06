/* =============================================================
   K.seq 積算コラム - カテゴリー絞り込み
   -------------------------------------------------------------
   ・記事カードと記事リンクは静的HTMLとして出力済みです。
     このスクリプトは「絞り込み」機能を付け足すだけの
     プログレッシブ・エンハンスメントです。
   ・JavaScript が無効でも、全記事がそのまま表示・閲覧できます。
   ・外部ライブラリは使用していません。
   ============================================================= */
(function () {
  "use strict";

  document.addEventListener("DOMContentLoaded", function () {
    var filter = document.querySelector(".col-filter");
    var list = document.getElementById("col-list");
    if (!filter || !list) return;

    var buttons = filter.querySelectorAll(".col-filter__btn");
    var cards = list.querySelectorAll(".col-card");

    function apply(cat) {
      cards.forEach(function (card) {
        var match = cat === "all" || card.getAttribute("data-category") === cat;
        card.hidden = !match;
      });
      buttons.forEach(function (btn) {
        var active = btn.getAttribute("data-filter") === cat;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      });
    }

    filter.addEventListener("click", function (event) {
      var btn = event.target.closest(".col-filter__btn");
      if (!btn) return;
      apply(btn.getAttribute("data-filter") || "all");
    });
  });
})();
