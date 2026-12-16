#include <string>
#include <vector>

#include <gtest/gtest.h>

#include "model-interface/bergamot.hpp"

namespace prefix = bergamot_target_prefix;

TEST(BergamotTargetPrefix, ValidateAcceptsSingleTags) {
  EXPECT_EQ(prefix::validate("##PT"), "");
  EXPECT_EQ(prefix::validate(">>por<<"), "");
}

TEST(BergamotTargetPrefix, ValidateRejectsEmptyAndWhitespace) {
  EXPECT_NE(prefix::validate(""), "");
  EXPECT_NE(prefix::validate("##PT "), "");
  EXPECT_NE(prefix::validate(">> por<<"), "");
  EXPECT_NE(prefix::validate("##\tPT"), "");
}

TEST(BergamotTargetPrefix, LeadingHashTagOverridesHashPrefix) {
  size_t end = 0;
  auto tag = prefix::leadingTag("##FR Hello there.", "##DE", end);
  ASSERT_TRUE(tag.has_value());
  EXPECT_EQ(*tag, "##FR");
  EXPECT_EQ(end, 4U);

  tag = prefix::leadingTag("  ##SWA\nHello", "##DE", end);
  ASSERT_TRUE(tag.has_value());
  EXPECT_EQ(*tag, "##SWA");
  EXPECT_EQ(end, 7U);

  tag = prefix::leadingTag("##FR", "##DE", end);
  ASSERT_TRUE(tag.has_value());
  EXPECT_EQ(*tag, "##FR");
}

TEST(BergamotTargetPrefix, LeadingTagNeedsTheSameFormAndABoundary) {
  size_t end = 0;
  EXPECT_FALSE(prefix::leadingTag("Hello ##FR", "##DE", end).has_value());
  EXPECT_FALSE(prefix::leadingTag("##FRENCH text", "##DE", end).has_value());
  EXPECT_FALSE(prefix::leadingTag("##fr text", "##DE", end).has_value());
  EXPECT_FALSE(prefix::leadingTag("##FRx text", "##DE", end).has_value());
  // A >>xxx<< input is not an override on a ## model, and the reverse.
  EXPECT_FALSE(prefix::leadingTag(">>fra<< text", "##DE", end).has_value());
  EXPECT_FALSE(prefix::leadingTag("##FR text", ">>por<<", end).has_value());
}

TEST(BergamotTargetPrefix, LeadingAngleTagOverridesAnglePrefix) {
  size_t end = 0;
  auto tag = prefix::leadingTag(">>pob<< Hello", ">>por<<", end);
  ASSERT_TRUE(tag.has_value());
  EXPECT_EQ(*tag, ">>pob<<");
  EXPECT_EQ(end, 7U);

  EXPECT_FALSE(prefix::leadingTag(">>pob<<Hello", ">>por<<", end).has_value());
  EXPECT_FALSE(prefix::leadingTag(">><< Hello", ">>por<<", end).has_value());
}

TEST(BergamotTargetPrefix, StripEchoedTagRemovesTheAppliedTag) {
  EXPECT_EQ(
      prefix::stripEchoedTag(">>por<< Olá mundo", ">>por<<"), "Olá mundo");
  EXPECT_EQ(prefix::stripEchoedTag("  >>por<<Olá", ">>por<<"), "Olá");
  EXPECT_EQ(prefix::stripEchoedTag("##DE Hallo Welt", "##DE"), "Hallo Welt");
  EXPECT_EQ(prefix::stripEchoedTag("##DE", "##DE"), "");
  // A custom prefix that is neither form is stripped when echoed too.
  EXPECT_EQ(prefix::stripEchoedTag("<2de> Hallo", "<2de>"), "Hallo");
  EXPECT_EQ(prefix::stripEchoedTag("<2de>Hallo", "<2de>"), "Hallo");
}

TEST(BergamotTargetPrefix, StripEchoedTagAcceptsSpacingBeforeTheClosingAngles) {
  EXPECT_EQ(prefix::stripEchoedTag(">>por <<Olá", ">>por<<"), "Olá");
  EXPECT_EQ(prefix::stripEchoedTag(">>por  << Olá", ">>por<<"), "Olá");
}

TEST(BergamotTargetPrefix, StripEchoedTagKeepsOtherTagsAndOrdinaryText) {
  // A literal tag the source carried is not the tag the piece was decoded
  // with, so it stays.
  EXPECT_EQ(
      prefix::stripEchoedTag("##US label ok", ">>por<<"), "##US label ok");
  EXPECT_EQ(
      prefix::stripEchoedTag(">>fra<< Bonjour", ">>por<<"), ">>fra<< Bonjour");
  EXPECT_EQ(prefix::stripEchoedTag(">>portu<< x", ">>por<<"), ">>portu<< x");
  EXPECT_EQ(prefix::stripEchoedTag("##FR Bonjour", "##DE"), "##FR Bonjour");
  EXPECT_EQ(prefix::stripEchoedTag("<2fr> Salut", "<2de>"), "<2fr> Salut");

  EXPECT_EQ(prefix::stripEchoedTag("Hallo Welt", "##DE"), "Hallo Welt");
  EXPECT_EQ(prefix::stripEchoedTag("Preis: ##DE", "##DE"), "Preis: ##DE");
  EXPECT_EQ(prefix::stripEchoedTag("##DEAL heute", "##DE"), "##DEAL heute");
  EXPECT_EQ(prefix::stripEchoedTag("a >>por<< b", ">>por<<"), "a >>por<< b");
  EXPECT_EQ(prefix::stripEchoedTag("", "##DE"), "");
  EXPECT_EQ(prefix::stripEchoedTag("##DE x", ""), "##DE x");
}

TEST(BergamotTargetPrefix, JoinKeepsSourceGapsAndDropsEchoes) {
  prefix::Split split;
  split.pieces = {"##DE One.", "##DE Two.", "##DE Three"};
  split.gaps = {"  ", " ", "\n\n", "\n"};
  split.tag = "##DE";
  std::vector<std::string> outputs = {"##DE Eins.", "Zwei.", "##DE Drei"};
  EXPECT_EQ(prefix::join(split, outputs), "  Eins. Zwei.\n\nDrei\n");
}

TEST(BergamotTargetPrefix, JoinKeepsALiteralTagOfAnotherForm) {
  prefix::Split split;
  split.pieces = {">>por<< Hello.", ">>por<< ##US label."};
  split.gaps = {"", " ", ""};
  split.tag = ">>por<<";
  std::vector<std::string> outputs = {">>por<< Olá.", "##US rótulo."};
  EXPECT_EQ(prefix::join(split, outputs), "Olá. ##US rótulo.");
}

TEST(BergamotTargetPrefix, JoinOfNoPiecesIsTheGap) {
  prefix::Split split;
  split.gaps = {""};
  EXPECT_EQ(prefix::join(split, {}), "");
}
