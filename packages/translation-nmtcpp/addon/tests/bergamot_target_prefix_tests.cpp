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

TEST(BergamotTargetPrefix, StripEchoedTagRemovesALeadingTag) {
  EXPECT_EQ(prefix::stripEchoedTag(">>por<< Olá mundo"), "Olá mundo");
  EXPECT_EQ(prefix::stripEchoedTag(">>por <<Olá"), "Olá");
  EXPECT_EQ(prefix::stripEchoedTag("##DE Hallo Welt"), "Hallo Welt");
  EXPECT_EQ(prefix::stripEchoedTag("##DE"), "");
}

TEST(BergamotTargetPrefix, StripEchoedTagKeepsOrdinaryText) {
  EXPECT_EQ(prefix::stripEchoedTag("Hallo Welt"), "Hallo Welt");
  EXPECT_EQ(prefix::stripEchoedTag("Preis: ##DEAL"), "Preis: ##DEAL");
  EXPECT_EQ(prefix::stripEchoedTag("##Hashtag"), "##Hashtag");
  EXPECT_EQ(prefix::stripEchoedTag("a >>por<< b"), "a >>por<< b");
  EXPECT_EQ(prefix::stripEchoedTag(""), "");
}

TEST(BergamotTargetPrefix, JoinKeepsSourceGapsAndDropsEchoes) {
  prefix::Split split;
  split.pieces = {"##DE One.", "##DE Two.", "##DE Three"};
  split.gaps = {"  ", " ", "\n\n", "\n"};
  std::vector<std::string> outputs = {"##DE Eins.", "Zwei.", "##DE Drei"};
  EXPECT_EQ(prefix::join(split, outputs), "  Eins. Zwei.\n\nDrei\n");
}

TEST(BergamotTargetPrefix, JoinOfNoPiecesIsTheGap) {
  prefix::Split split;
  split.gaps = {""};
  EXPECT_EQ(prefix::join(split, {}), "");
}
